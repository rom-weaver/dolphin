#!/usr/bin/env node
// Boots a ROM with a locally built core in headless Chromium through EmulatorJS and
// checks that the game-start event fires and the canvas is not blank.
// usage: boot-test.mjs <core> <rom-file> <out-dir>
// env: EXPECT_AUDIO=1 also requires a running AudioContext and a stream of sample batches,
//      EJS_DATA_DIR (required), PLAYWRIGHT_DIR (dir containing node_modules/playwright), BOOT_TIMEOUT_MS
import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const [core, romFile, outDir] = process.argv.slice(2);
if (!core || !romFile || !outDir) {
  console.error('usage: boot-test.mjs <core> <rom-file> <out-dir>');
  process.exit(2);
}
const playwrightDir = process.env.PLAYWRIGHT_DIR;
if (!playwrightDir) {
  console.error('error: set PLAYWRIGHT_DIR to a directory whose node_modules contains playwright');
  process.exit(2);
}
if (!process.env.EJS_DATA_DIR) {
  console.error('error: set EJS_DATA_DIR to the EmulatorJS 4.2.3 "data" directory');
  process.exit(2);
}
const BOOT_TIMEOUT_MS = Number(process.env.BOOT_TIMEOUT_MS ?? 120000);
if (!Number.isFinite(BOOT_TIMEOUT_MS) || BOOT_TIMEOUT_MS <= 0) {
  console.error(`usage error: BOOT_TIMEOUT_MS must be a positive number, got "${process.env.BOOT_TIMEOUT_MS}"`);
  process.exit(2);
}
if (!existsSync(romFile) || !statSync(romFile).isFile()) {
  console.error(`error: ROM not found: ${romFile}`);
  process.exit(2);
}
const MIN_DISTINCT_COLORS = 2;
const SETTLE_MS = 3000;
const AUDIO_WINDOW_MS = 2500;
const MIN_AUDIO_ADVANCE_SEC = 1.5;
const expectAudio = process.env.EXPECT_AUDIO === '1';

// Records every AudioContext and the sample buffers the core creates on it.
const AUDIO_PROBE = () => {
  const probe = { contexts: [], batches: 0, frames: 0, peak: 0 };
  window.audioProbe = probe;
  const OriginalContext = window.AudioContext;
  window.AudioContext = class extends OriginalContext {
    constructor(...args) {
      super(...args);
      probe.contexts.push(this);
    }
    createBuffer(channels, frames, rate) {
      const buffer = super.createBuffer(channels, frames, rate);
      probe.batches += 1;
      probe.frames += frames;
      const getChannelData = buffer.getChannelData.bind(buffer);
      buffer.getChannelData = (channel) => {
        const data = getChannelData(channel);
        probe.pending = probe.pending ?? [];
        probe.pending.push(data);
        return data;
      };
      return buffer;
    }
  };
};

// Snapshot of the probe; peak is read from buffers after the core has filled them.
const readAudioProbe = () => {
  const probe = window.audioProbe;
  for (const data of probe.pending ?? []) {
    for (const sample of data) probe.peak = Math.max(probe.peak, Math.abs(sample));
  }
  probe.pending = [];
  const context = probe.contexts[0];
  return {
    contexts: probe.contexts.length,
    state: context?.state,
    currentTime: context?.currentTime,
    batches: probe.batches,
    frames: probe.frames,
    peak: probe.peak,
  };
};

const { chromium } = createRequire(join(resolve(playwrightDir), 'package.json'))('playwright');
const serveScript = join(dirname(fileURLToPath(import.meta.url)), 'serve.mjs');

function startServer(romDir) {
  const child = spawn(process.execPath, [serveScript, '--port', '0', '--rom-dir', romDir], {
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const ready = new Promise((resolveUrl, reject) => {
    child.once('exit', (code) => reject(new Error(`serve.mjs exited with ${code}`)));
    child.stdout.on('data', (chunk) => {
      const match = /listening on (\S+)/.exec(chunk.toString());
      if (match) resolveUrl(match[1]);
    });
  });
  return { child, ready };
}

// Counts distinct colors in a PNG by decoding it in a scratch page.
async function countDistinctColors(browser, png) {
  const page = await browser.newPage();
  const count = await page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    const colors = new Set();
    for (let i = 0; i < data.length; i += 4) colors.add((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
    return colors.size;
  }, png.toString('base64'));
  await page.close();
  return count;
}

// Passes when the context runs, its clock advances, and sample batches keep arriving.
// `peak` is logged for diagnosis only and is not asserted.
async function checkAudio(page) {
  const before = await page.evaluate(readAudioProbe);
  await page.waitForTimeout(AUDIO_WINDOW_MS);
  const after = await page.evaluate(readAudioProbe);
  console.log(`audio before: ${JSON.stringify(before)}`);
  console.log(`audio after:  ${JSON.stringify(after)}`);
  const isLive =
    after.state === 'running' &&
    after.currentTime - before.currentTime >= MIN_AUDIO_ADVANCE_SEC &&
    after.batches > before.batches &&
    after.frames > before.frames;
  if (!isLive) console.error('audio path is not live');
  return isLive;
}

await mkdir(outDir, { recursive: true });
const server = startServer(dirname(resolve(romFile)));
const consoleLines = [];
let browser;
let exitCode = 1;
try {
  const baseUrl = await server.ready;
  browser = await chromium.launch({
    headless: true,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
  if (expectAudio) await page.addInitScript(AUDIO_PROBE);
  page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => consoleLines.push(`[pageerror] ${error.stack || error.message}`));
  page.on('requestfailed', (request) => consoleLines.push(`[requestfailed] ${request.url()}`));

  const romUrl = `/roms/${encodeURIComponent(basename(romFile))}`;
  await page.goto(`${baseUrl}/?core=${encodeURIComponent(core)}&rom=${encodeURIComponent(romUrl)}`);
  await page.waitForFunction(() => window.crossOriginIsolated === true, null, { timeout: 5000 });
  await page.waitForFunction(() => window.ejsGameStarted === true, null, { timeout: BOOT_TIMEOUT_MS });
  await page.waitForTimeout(SETTLE_MS);

  const screenshot = await page.locator('#game canvas').first().screenshot({ path: join(outDir, 'screenshot.png') });
  const distinctColors = await countDistinctColors(browser, screenshot);
  console.log(`game started; distinct colors in screenshot: ${distinctColors}`);
  exitCode = distinctColors >= MIN_DISTINCT_COLORS ? 0 : 1;
  if (exitCode) console.error('screenshot looks blank');
  if (expectAudio && !(await checkAudio(page))) exitCode = 1;
} catch (error) {
  exitCode = 1;
  console.error(`boot failed: ${error.message}`);
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(outDir, 'failure.png') }).catch(() => {});
} finally {
  await writeFile(join(outDir, 'console.log'), `${consoleLines.join('\n')}\n`);
  await browser?.close();
  server.child.removeAllListeners('exit');
  server.child.kill();
}
process.exit(exitCode);
