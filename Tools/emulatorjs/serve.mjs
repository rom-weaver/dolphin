#!/usr/bin/env node
// Serves EmulatorJS 4.2.3 data with locally built cores overlaid and cross-origin isolated.
// Adds a test page at /?core=<name>&rom=<url>.
import { createServer } from 'node:http';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, normalize, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { outDir } from './paths.mjs';

const toolsDir = dirname(fileURLToPath(import.meta.url));
const MIME_TYPES = {
  '.css': 'text/css',
  '.data': 'application/octet-stream',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};
const ISOLATION_HEADERS = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const testPage = (systemZip) => `<!doctype html>
<meta charset="utf-8">
<title>EmulatorJS core test</title>
<style>html,body{margin:0;height:100%;background:#000}#game{width:100%;height:100%}</style>
<div id="game"></div>
<script>
  const params = new URLSearchParams(location.search);
  window.EJS_player = '#game';
  window.EJS_core = params.get('core');
  window.EJS_gameUrl = params.get('rom');
  window.EJS_pathtodata = '/';
  window.EJS_threads = true;
  window.EJS_startOnLoaded = true;
  // ?debug=1: EmulatorJS logs the core's output to the console.
  if (params.get('debug') === '1') window.EJS_DEBUG_XX = true;
  // Without this, core options saved/defaulted by EmulatorJS do not reach the core at load.
  window.EJS_disableLocalStorage = true;
  const defaultOptions = {};
  for (const [key, value] of params) if (key.startsWith('opt.')) defaultOptions[key.slice(4)] = value;
  if (Object.keys(defaultOptions).length) window.EJS_defaultOptions = defaultOptions;
  if (${systemZip ? 'true' : 'false'}) {
    window.EJS_externalFiles = { '/home/web_user/retroarch/system/': '/system.zip' };
  }
  window.EJS_onGameStart = () => {
    window.ejsGameStarted = true;
    console.log('EJS_onGameStart');
  };
</script>
<script src="/loader.js"></script>
`;

let values;
try {
  ({ values } = parseArgs({
    options: {
      port: { type: 'string', default: '8080' },
      'data-dir': { type: 'string', default: process.env.EJS_DATA_DIR },
      'cores-dir': { type: 'string', default: outDir },
      'rom-dir': { type: 'string', default: process.env.EJS_ROM_DIR },
      'system-zip': { type: 'string', default: process.env.SYSTEM_ZIP },
    },
  }));
} catch (error) {
  console.error(`error: ${error.message.split('\n')[0]}`);
  process.exit(2);
}
if (!/^\d+$/.test(values.port) || Number(values.port) > 65535) {
  console.error(`error: --port must be an integer from 0 to 65535, got "${values.port}"`);
  process.exit(2);
}

const dataDir = values['data-dir'];
if (!dataDir) {
  console.error('error: pass --data-dir or set EJS_DATA_DIR to the EmulatorJS 4.2.3 "data" directory');
  process.exit(2);
}
const overlayDirs = [
  values['cores-dir'],
  dataDir,
].map((dir) => resolve(dir));
const systemZip = values['system-zip'] ? resolve(values['system-zip']) : null;
if (systemZip && !existsSync(systemZip)) {
  console.error(`error: --system-zip file not found: ${systemZip}`);
  process.exit(2);
}
const romDir = values['rom-dir'] ? resolve(values['rom-dir']) : null;

// Name the served cores, so a run against a stale build is visible in its log.
const coresDir = resolve(overlayDirs[0], 'cores');
const builtCores = existsSync(coresDir) ? readdirSync(coresDir).filter((name) => name.endsWith('.data')) : [];
if (builtCores.length === 0) console.error(`warning: no built cores in ${coresDir}`);
for (const name of builtCores) {
  const { size, mtime } = statSync(resolve(coresDir, name));
  console.error(`serving ${resolve(coresDir, name)} (${size} bytes, built ${mtime.toISOString()})`);
}

// Returns the file under root for a URL path, or null when it escapes root.
function resolveInside(root, urlPath) {
  const target = resolve(root, `.${normalize(`/${urlPath}`)}`);
  return target === root || target.startsWith(root + sep) ? target : null;
}

async function findFile(urlPath) {
  const candidates = [];
  if (urlPath === '/system.zip' && systemZip) {
    candidates.push(systemZip);
  } else if (romDir && urlPath.startsWith('/roms/')) {
    candidates.push(resolveInside(romDir, urlPath.slice('/roms/'.length)));
  } else {
    for (const root of overlayDirs) candidates.push(resolveInside(root, urlPath));
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    const info = await stat(candidate).catch(() => null);
    if (info?.isFile()) return candidate;
  }
  return null;
}

async function handle(request, response) {
  const { pathname } = new URL(request.url, 'http://localhost');
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    response.writeHead(400, ISOLATION_HEADERS).end('bad path');
    return;
  }
  if (decodedPath === '/' || decodedPath === '/index.html') {
    response.writeHead(200, { ...ISOLATION_HEADERS, 'Content-Type': MIME_TYPES['.html'] }).end(testPage(Boolean(systemZip)));
    return;
  }
  const file = await findFile(decodedPath);
  if (!file) {
    response.writeHead(404, ISOLATION_HEADERS).end('not found');
    return;
  }
  const extension = file.slice(file.lastIndexOf('.'));
  response
    .writeHead(200, { ...ISOLATION_HEADERS, 'Content-Type': MIME_TYPES[extension] ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
    .end(await readFile(file));
}

const server = createServer((request, response) => {
  handle(request, response).catch((error) => {
    console.error(`request ${request.url} failed: ${error.message}`);
    if (!response.headersSent) response.writeHead(500, ISOLATION_HEADERS);
    response.end('internal error');
  });
});

server.on('error', (error) => {
  console.error(`error: cannot listen on port ${values.port}: ${error.message}`);
  process.exit(2);
});

server.listen(Number(values.port), '127.0.0.1', () => {
  console.log(`listening on http://127.0.0.1:${server.address().port}`);
});
