#!/usr/bin/env node
// Boots a ROM with a locally built core in headless Chromium through EmulatorJS.
// Checks that the game-start event fires and the canvas is not blank.
// usage: boot-test.mjs <core> <rom-file> <out-dir>
// EXPECT_BOOT_FAILURE=1 (0 or 1) is a regression mode for a disc that cannot boot.
//      The report is window.EJS_dolphinBootFailure or a DOLPHIN_BOOT_FAILED console line.
//      A report passes only before game start or within BOOT_FAILURE_WINDOW_MS after it.
//      The on-page message must show the same text. The page must still answer afterwards.
//      It fails when the game starts normally or nothing is reported.
//      The audio, volume, WebAssembly JIT, save, reference, OpenGL error, soak and key checks
//      do not apply, so setting any of them with it is a usage error.
// env: EXPECT_AUDIO=1 also requires a running AudioContext and a stream of sample batches,
//      EJS_DATA_DIR (required), PLAYWRIGHT_DIR (dir containing node_modules/playwright), BOOT_TIMEOUT_MS
//      SYSTEM_ZIP=<file> served at /system.zip and extracted into the RetroArch system dir
//      CORE_OPTIONS=key=value,key=value core options set as EJS_defaultOptions
//        (a Null value skips the blank-screenshot check only when the core declares Null for that option.
//        A debug build does. RetroArch drops undeclared values, so a release build runs Hardware.)
//      RUN_SECONDS=<n> keeps running n seconds after game start (default 0: off). Fails on any page
//        error (except the Wake Lock denial) or when the frame count does not advance.
//        Also logs the max lag of a 50 ms timer as a responsiveness diagnostic, and the frames per second.
//      REFERENCE_PNG=<file> compares the canvas screenshot with this image. Both are averaged into
//        8x6 blocks. It fails when the mean R, G and B difference (0-255) exceeds REFERENCE_MAX_DIFF
//        (default 20), or when the sizes differ. It catches framing, cropping and large color
//        changes, not missing details.
//      EXPECT_JIT=1 fails unless the WebAssembly JIT (dolphin_cpu_core=6) created modules and translated
//        blocks and rejected none, read from the core's gcw_jit_stat counters (shared memory, so any thread)
//      EXPECT_SAVE=1 reads the core's save file through EmulatorJS (getSaveFile). It requires a 2 MiB
//        card with a valid header. It waits for EmulatorJS to persist the save, then runs its
//        beforeunload handler. IndexedDB must keep the save. It then does a plain page.reload(),
//        SAVE_RELOADS times (default 1), and requires the same bytes.
//      FAIL_ON_GL_ERRORS=1 fails when any console message contains "WebGL:", "WebGL warning:",
//        "WebGL error:", "GL_INVALID" or "INVALID_"
//      EXPECT_AUDIO_PEAK=1 (with EXPECT_AUDIO=1) also requires a nonzero sample peak, which needs a title
//        that makes sound. gxtest is silent.
//      KEYS=<list> presses keys after game start, before the checks. Comma separated Playwright key names,
//        or wait=<ms>. EmulatorJS maps keys to a RetroPad: Enter Start, arrows D-pad, z A, x B.
//        Example: KEYS=wait=2000,ArrowDown,z
//      EXPECT_VOLUME=1 fails unless EmulatorJS's volume and mute control the core's gain node
//        (Module.AL.currentCtx.sources[0].gain). It checks the start value, volume 0, volume 0.5, and mute.
//        Routing is checked only if the core connects buffer sources: then it also fails unless their
//        audio reaches the output through that gain. With no buffer sources, routing is reported as unverified.
//      The game run also checks RetroArch's screenshot readback (gameManager.screenshot()). It makes up to
//      READBACK_ATTEMPTS calls, READBACK_GAP_MS apart, and passes on the first picture that is not blank or clipped.
//      Then the canvas must still show a picture. A Null video core (CORE_OPTIONS, see above) skips it.
//      BROWSER=chromium|firefox (default chromium). Firefox needs a display and software GL:
//        LIBGL_ALWAYS_SOFTWARE=1 xvfb-run -a ... ; FIREFOX_EXECUTABLE=<path to firefox> (required)
//      EJS_DEBUG=1 turns on EmulatorJS debug mode, so the core's own log lines (RetroArch and libretro)
//        reach console.log in the out dir.
//      CHROMIUM_EXECUTABLE=<path> runs that Chrome or Chromium instead of Playwright's own download
//        (for example Chrome for Testing, when Playwright's download host is unreachable).
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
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
const envFlag = (name) => {
  const value = process.env[name] ?? '0';
  if (!['0', '1'].includes(value)) {
    console.error(`usage error: ${name} must be 0 or 1, got "${value}"`);
    process.exit(2);
  }
  return value === '1';
};
const expectAudio = envFlag('EXPECT_AUDIO');
const RUN_SECONDS = Number(process.env.RUN_SECONDS ?? 0);
if (!Number.isFinite(RUN_SECONDS) || RUN_SECONDS < 0) {
  console.error(`usage error: RUN_SECONDS must be a non-negative number, got "${process.env.RUN_SECONDS}"`);
  process.exit(2);
}
const systemZip = process.env.SYSTEM_ZIP ? resolve(process.env.SYSTEM_ZIP) : null;
if (systemZip && !existsSync(systemZip)) {
  console.error(`error: SYSTEM_ZIP not found: ${systemZip}`);
  process.exit(2);
}
const coreOptions = [];
for (const pair of (process.env.CORE_OPTIONS ?? '').split(',').filter(Boolean)) {
  const index = pair.indexOf('=');
  if (index < 1) {
    console.error(`usage error: CORE_OPTIONS entries must be key=value, got "${pair}"`);
    process.exit(2);
  }
  coreOptions.push([pair.slice(0, index), pair.slice(index + 1)]);
}
const referencePng = process.env.REFERENCE_PNG ? resolve(process.env.REFERENCE_PNG) : null;
if (referencePng && !existsSync(referencePng)) {
  console.error(`error: REFERENCE_PNG not found: ${referencePng}`);
  process.exit(2);
}
const REFERENCE_MAX_DIFF = Number(process.env.REFERENCE_MAX_DIFF ?? 20);
if (!Number.isFinite(REFERENCE_MAX_DIFF) || REFERENCE_MAX_DIFF < 0) {
  console.error(`usage error: REFERENCE_MAX_DIFF must be a non-negative number, got "${process.env.REFERENCE_MAX_DIFF}"`);
  process.exit(2);
}
const REFERENCE_BLOCKS_ACROSS = 8;
const REFERENCE_BLOCKS_DOWN = 6;
const failOnGlErrors = envFlag('FAIL_ON_GL_ERRORS');
const expectAudioPeak = envFlag('EXPECT_AUDIO_PEAK');
const keySequence = (process.env.KEYS ?? '').split(',').filter(Boolean);
const KEY_HOLD_MS = 150;
const KEY_GAP_MS = 700;
const expectJit = envFlag('EXPECT_JIT');
const expectVolume = envFlag('EXPECT_VOLUME');
const expectSave = envFlag('EXPECT_SAVE');
const saveReloadsValue = process.env.SAVE_RELOADS ?? '1';
const SAVE_RELOADS = Number(saveReloadsValue);
if (!Number.isInteger(SAVE_RELOADS) || SAVE_RELOADS < 1) {
  console.error(`usage error: SAVE_RELOADS must be a positive integer, got "${saveReloadsValue}"`);
  process.exit(2);
}
const expectBootFailure = envFlag('EXPECT_BOOT_FAILURE');
if (expectBootFailure) {
  const conflicts = [
    ['EXPECT_AUDIO', expectAudio],
    ['EXPECT_AUDIO_PEAK', expectAudioPeak],
    ['EXPECT_VOLUME', expectVolume],
    ['EXPECT_JIT', expectJit],
    ['EXPECT_SAVE', expectSave],
    ['SAVE_RELOADS', process.env.SAVE_RELOADS !== undefined],
    ['REFERENCE_PNG', referencePng !== null],
    ['FAIL_ON_GL_ERRORS', failOnGlErrors],
    ['RUN_SECONDS', RUN_SECONDS > 0],
    ['KEYS', keySequence.length > 0],
  ].filter(([, isSet]) => isSet).map(([name]) => name);
  if (conflicts.length) {
    console.error(`usage error: EXPECT_BOOT_FAILURE=1 cannot be combined with ${conflicts.join(', ')}`);
    process.exit(2);
  }
}
// The core gives up 30 s after its first retro_run; the window is twice that.
const BOOT_FAILURE_WINDOW_MS = 60000;
const BOOT_FAILURE_POLL_MS = 250;
const BOOT_FAILURE_LINE = /^\[error\] DOLPHIN_BOOT_FAILED: (.*)$/;
const JIT_WINDOW_MS = 30000;
const GL_ERROR_PATTERN = /WebGL( warning| error)?:|GL_INVALID|INVALID_/;
const browserName = process.env.BROWSER ?? 'chromium';
if (!['chromium', 'firefox'].includes(browserName)) {
  console.error(`usage error: BROWSER must be chromium or firefox, got "${browserName}"`);
  process.exit(2);
}
// Playwright drives only its own Firefox build, so point this at Playwright's firefox binary.
const firefoxExecutable = process.env.FIREFOX_EXECUTABLE;
if (browserName === 'firefox' && (!firefoxExecutable || !existsSync(firefoxExecutable))) {
  console.error("usage error: BROWSER=firefox needs FIREFOX_EXECUTABLE=<path to Playwright's firefox binary>");
  process.exit(2);
}
const READBACK_ATTEMPTS = 3;
const READBACK_GAP_MS = 2000;
// Share of the canvas capture's non-black extent, across and down, that a readback must reach.
const READBACK_MIN_EXTENT = 0.9;
// Pixels whose R+G+B sum is at or below this are dark noise, not picture.
const NON_BLACK_SUM = 24;
const IGNORED_PAGE_ERRORS = [/Wake Lock/i];

// Records each AudioContext and the sample buffers the core creates on it.
// Samples are kept only when recordSamples is set, since nothing else drains them.
// It also records where buffer sources connect and which gain nodes reach the output.
const AUDIO_PROBE = (recordSamples) => {
  const probe = {
    contexts: [],
    batches: 0,
    frames: 0,
    peak: 0,
    sources: 0,
    sourcesToDestination: 0,
    lastSourceTarget: null,
    gainsToDestination: new WeakSet(),
  };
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
      if (!recordSamples) return buffer;
      const getChannelData = buffer.getChannelData.bind(buffer);
      buffer.getChannelData = (channel) => {
        const data = getChannelData(channel);
        probe.pending = probe.pending ?? [];
        probe.pending.push(data);
        return data;
      };
      return buffer;
    }
    createBufferSource() {
      const source = super.createBufferSource();
      const connect = source.connect.bind(source);
      source.connect = (target, ...rest) => {
        probe.sources += 1;
        if (target === this.destination) probe.sourcesToDestination += 1;
        probe.lastSourceTarget = target;
        return connect(target, ...rest);
      };
      return source;
    }
    createGain() {
      const gain = super.createGain();
      const connect = gain.connect.bind(gain);
      gain.connect = (target, ...rest) => {
        if (target === this.destination) probe.gainsToDestination.add(gain);
        return connect(target, ...rest);
      };
      return gain;
    }
  };
};

// Snapshot of the probe; peak is read from buffers after the core has filled them.
const readAudioProbe = () => {
  const probe = window.audioProbe;
  for (const data of probe.pending ?? []) {
    // Firefox detaches the channel data after use; skip that batch for the peak.
    try {
      for (const sample of data) probe.peak = Math.max(probe.peak, Math.abs(sample));
    } catch {}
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

const { chromium, firefox } = createRequire(join(resolve(playwrightDir), 'package.json'))('playwright');
const serveScript = join(dirname(fileURLToPath(import.meta.url)), 'serve.mjs');

function startServer(romDir) {
  const args = [serveScript, '--port', '0', '--rom-dir', romDir];
  if (systemZip) args.push('--system-zip', systemZip);
  const child = spawn(process.execPath, args, {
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

// Sums the resident set size (RSS) of the browser process tree, in KiB.
// Leaves out the static server and its children.
function browserRssKb(serverPid) {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,rss='], { encoding: 'utf8' })
    .trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const children = new Map();
  for (const [pid, ppid, rss] of rows) children.set(ppid, [...(children.get(ppid) ?? []), [pid, rss]]);
  const sum = (parent) => (children.get(parent) ?? [])
    .filter(([pid]) => pid !== serverPid)
    .reduce((total, [pid, rss]) => total + rss + sum(pid), 0);
  return sum(process.pid);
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

// Size of a PNG and the extent of its non-black pixels, as fractions of the width and height.
async function pictureExtent(browser, png, nonBlackSum) {
  const page = await browser.newPage();
  const result = await page.evaluate(async ([base64, threshold]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext('2d');
    context.drawImage(image, 0, 0);
    const { data } = context.getImageData(0, 0, image.width, image.height);
    let minX = image.width;
    let minY = image.height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const offset = (y * image.width + x) * 4;
        if (data[offset] + data[offset + 1] + data[offset + 2] <= threshold) continue;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    if (maxX < 0) return { width: image.width, height: image.height, across: null, down: null };
    return {
      width: image.width,
      height: image.height,
      across: (maxX - minX + 1) / image.width,
      down: (maxY - minY + 1) / image.height,
    };
  }, [png.toString('base64'), nonBlackSum]);
  await page.close();
  return result;
}

// Mean absolute R, G, B difference (0-255) of the block averages of two PNGs.
// Returns null when their sizes differ.
async function blockMeanDifference(browser, pngA, pngB) {
  const page = await browser.newPage();
  const difference = await page.evaluate(async ([base64A, base64B, blocksAcross, blocksDown]) => {
    const readPixels = async (base64) => {
      const image = new Image();
      image.src = `data:image/png;base64,${base64}`;
      await image.decode();
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      return { width: image.width, height: image.height, data: context.getImageData(0, 0, image.width, image.height).data };
    };
    const [a, b] = [await readPixels(base64A), await readPixels(base64B)];
    if (a.width !== b.width || a.height !== b.height) return null;
    // Compare block averages. Animation and renderer filtering matter little, but cropping and
    // misplacement still count.
    const blockMeans = ({ width, height, data }) => {
      const cellWidth = Math.ceil(width / blocksAcross);
      const cellHeight = Math.ceil(height / blocksDown);
      const sums = new Float64Array(blocksAcross * blocksDown * 3);
      const counts = new Float64Array(blocksAcross * blocksDown);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const block = Math.floor(y / cellHeight) * blocksAcross + Math.floor(x / cellWidth);
          const offset = (y * width + x) * 4;
          sums[block * 3] += data[offset];
          sums[block * 3 + 1] += data[offset + 1];
          sums[block * 3 + 2] += data[offset + 2];
          counts[block] += 1;
        }
      }
      return sums.map((sum, i) => sum / counts[Math.floor(i / 3)]);
    };
    const [meansA, meansB] = [blockMeans(a), blockMeans(b)];
    let sum = 0;
    for (let i = 0; i < meansA.length; i++) sum += Math.abs(meansA[i] - meansB[i]);
    return sum / meansA.length;
  }, [pngA.toString('base64'), pngB.toString('base64'), REFERENCE_BLOCKS_ACROSS, REFERENCE_BLOCKS_DOWN]);
  await page.close();
  return difference;
}

// Maps each option key the core declared to its list of values, read from EmulatorJS's core option list
// ("key|description; value|value|..." per line). Returns null when the list is unavailable.
function readDeclaredCoreOptions(page) {
  return page.evaluate(() => {
    let text;
    try {
      text = window.EJS_emulator.gameManager.getCoreOptions();
    } catch {
      return null;
    }
    if (typeof text !== 'string') return null;
    return Object.fromEntries(text.split('\n').filter(Boolean).map((line) => {
      const [key, values] = line.split('; ');
      return [key.split('|')[0], (values ?? '').split('|')];
    }));
  });
}

// True when a CORE_OPTIONS entry sets Null and the core lists Null for that key.
// A core that does not list the value never runs it, so the blank check must stay on.
async function isNullVideoDeclared(page) {
  const wanted = coreOptions.filter(([, value]) => value === 'Null');
  if (!wanted.length) return false;
  const declared = await readDeclaredCoreOptions(page);
  if (!declared) {
    console.warn('core option list unavailable: not skipping the blank-screenshot check');
    return false;
  }
  const isDeclared = wanted.some(([key]) => declared[key]?.includes('Null'));
  if (!isDeclared) console.warn(`the core does not declare Null for ${wanted.map(([key]) => key).join(', ')}: it runs its default, checking the screenshot`);
  return isDeclared;
}

// Users see EmulatorJS's on-page message (.ejs_message). It must show the reported text.
async function showsMessage(page, message) {
  const squash = (text) => text.replace(/\s+/g, ' ').trim();
  try {
    const shown = await withDeadline(page.evaluate(() => document.querySelector('.ejs_message')?.innerText ?? null), CHECK_DEADLINE_MS, 'on-page message read');
    if (shown === null || !squash(shown).includes(squash(message))) {
      console.error(`boot failure reported but not shown on the page: expected "${message}" in .ejs_message, found ${shown === null ? 'no message element' : `"${shown}"`}`);
      return false;
    }
  } catch (error) {
    console.error(`boot failure reported but the on-page message could not be read: ${error.message}`);
    return false;
  }
  console.log('boot failure message shown on the page');
  return true;
}

// Waits for the boot failure report, then checks the page shows it and still answers.
// The window starts at game start; a report before that is accepted at once.
async function checkBootFailure(page, pageStart) {
  const readReport = () => withDeadline(page.evaluate(() => window.EJS_dolphinBootFailure ?? null), CHECK_DEADLINE_MS, 'boot failure flag read').catch(() => null);
  const consoleMessage = () => consoleLines.map((line) => BOOT_FAILURE_LINE.exec(line)?.[1]).find(Boolean);
  const hasStarted = () => consoleLines.some((line) => line.includes('EJS_onGameStart'));
  let startedAt = null;
  const windowEnded = () =>
    startedAt === null ? Date.now() - pageStart > BOOT_TIMEOUT_MS : Date.now() - startedAt > BOOT_FAILURE_WINDOW_MS;
  let message = consoleMessage() ?? (await readReport());
  while (!message) {
    if (startedAt === null && hasStarted()) startedAt = Date.now();
    if (windowEnded()) break;
    await page.waitForTimeout(BOOT_FAILURE_POLL_MS);
    message = consoleMessage() ?? (await readReport());
  }
  if (!message) {
    console.error(hasStarted()
      ? `boot failure not reported: the game started and no failure was reported within ${BOOT_FAILURE_WINDOW_MS} ms of game start (a disc that boots, or a core without the report)`
      : `boot failure not reported: no failure report and no game start within ${BOOT_TIMEOUT_MS} ms (the page may be frozen)`);
    return false;
  }
  console.log(`boot failure reported: ${message}`);
  if (!(await showsMessage(page, message))) return false;
  try {
    await withDeadline(page.evaluate(() => 1 + 1), CHECK_DEADLINE_MS, 'page answer check');
  } catch (error) {
    console.error(`boot failure reported but the page does not answer afterwards: ${error.message}`);
    return false;
  }
  return true;
}

// Passes when the context runs, its clock advances, and sample batches keep arriving.
// `peak` is asserted only with EXPECT_AUDIO_PEAK=1.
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
  if (expectAudioPeak && !(after.peak > 0)) console.error('audio peak is zero: the samples are silent');
  return isLive && (!expectAudioPeak || after.peak > 0);
}

// EmulatorJS drives volume only through Module.AL.currentCtx, which the audio patch fills in.
// Each step is read back from the gain node of the same Module object EmulatorJS holds.
async function checkVolume(page) {
  const report = await page.evaluate(() => {
    const emulator = window.EJS_emulator;
    const gain = () => emulator.Module.AL?.currentCtx?.sources?.[0]?.gain?.gain.value;
    const start = { name: 'start', expected: emulator.muted ? 0 : emulator.volume, actual: gain() };
    const result = [start];
    const step = (name, expected, action) => {
      action();
      result.push({ name, expected, actual: gain() });
    };
    step('volume 0', 0, () => emulator.setVolume(0));
    step('volume 0.5', 0.5, () => {
      emulator.volume = 0.5;
      emulator.setVolume(0.5);
    });
    // The same two statements as EmulatorJS's mute button handler.
    step('mute', 0, () => {
      emulator.muted = true;
      emulator.setVolume(0);
    });
    emulator.muted = false;
    emulator.setVolume(start.expected);
    // A gain that changes proves nothing unless the core's samples pass through it.
    const probe = window.audioProbe;
    const exposedGain = emulator.Module.AL?.currentCtx?.sources?.[0]?.gain;
    const routing = {
      sources: probe.sources,
      toDestination: probe.sourcesToDestination,
      lastIsGain: probe.lastSourceTarget === exposedGain,
      gainToOutput: probe.gainsToDestination.has(exposedGain),
    };
    return { steps: result, routing };
  });
  console.log(`volume: ${JSON.stringify(report.steps)}`);
  const failed = report.steps.filter((step) => step.actual !== step.expected);
  for (const step of failed) console.error(`volume step "${step.name}": gain ${step.actual}, expected ${step.expected}`);
  const { routing } = report;
  console.log(`volume routing: ${JSON.stringify(routing)}`);
  if (routing.sources === 0) {
    console.warn('volume routing unverified: the core connected no audio buffer sources (audio context not running?)');
    return failed.length === 0;
  }
  const routed = routing.toDestination === 0 && routing.lastIsGain && routing.gainToOutput;
  if (!routed) console.error('volume routing: audio does not pass from the core through the gain node EmulatorJS controls to the output');
  return failed.length === 0 && routed;
}

async function pressKeys(page) {
  for (const key of keySequence) {
    const wait = /^wait=(\d+)$/.exec(key);
    if (wait) await page.waitForTimeout(Number(wait[1]));
    else {
      await page.keyboard.press(key, { delay: KEY_HOLD_MS });
      await page.waitForTimeout(KEY_GAP_MS);
    }
  }
  if (keySequence.length) await page.screenshot({ path: join(outDir, 'after-keys.png') });
}

// Reads the WasmJit counters (instances, modules installed, blocks translated, modules rejected).
// Blocks are translated once they are hot, so it waits for the first module.
async function checkJit(page) {
  const readStats = () => page.evaluate(() => {
    const stat = window.EJS_emulator?.Module?._gcw_jit_stat;
    return stat ? [0, 1, 2, 3, 4].map((which) => stat(which)) : null;
  });
  const deadline = Date.now() + JIT_WINDOW_MS;
  let stats = await readStats();
  while (stats && stats[1] === 0 && Date.now() < deadline) {
    await page.waitForTimeout(500);
    stats = await readStats();
  }
  if (!stats) {
    console.error('JIT check: the core has no gcw_jit_stat export');
    return false;
  }
  const [jits, modules, blocks, rejected, chaining] = stats;
  console.log(`WasmJit: ${jits} instance(s), ${modules} module(s), ${blocks} block(s) translated, ${rejected} module(s) rejected, chaining ${chaining ? 'on' : 'off'}`);
  if (modules === 0 || blocks === 0 || rejected !== 0) {
    console.error('JIT check failed: expected translated modules and no rejected module');
    return false;
  }
  return true;
}

const MEMORY_CARD_BYTES = 2 * 1024 * 1024;
const MEMORY_CARD_HEADER_BYTES = 0x1fc;
const MEMORY_CARD_SIZE_MBITS = 0x10;
const SAVE_PERSIST_MS = 15000;
const EXIT_SETTLE_MS = 3000;

// Returns why a memory card image is not a valid formatted 251-block card, or null.
// The header checksums are the additive and inverse 16-bit sums over the first 0x1fc bytes.
function memoryCardProblem(card) {
  if (!card) return 'no save file';
  if (card.length !== MEMORY_CARD_BYTES) return `save file is ${card.length} bytes, expected ${MEMORY_CARD_BYTES}`;
  let sum = 0;
  let inverseSum = 0;
  for (let offset = 0; offset < MEMORY_CARD_HEADER_BYTES; offset += 2) {
    const word = card.readUInt16BE(offset);
    sum = (sum + word) & 0xffff;
    inverseSum = (inverseSum + (word ^ 0xffff)) & 0xffff;
  }
  if (sum === 0xffff) sum = 0;
  if (inverseSum === 0xffff) inverseSum = 0;
  if (card.readUInt16BE(MEMORY_CARD_HEADER_BYTES) !== sum || card.readUInt16BE(MEMORY_CARD_HEADER_BYTES + 2) !== inverseSum) {
    return 'memory card header checksum is invalid';
  }
  if (card.readUInt16BE(0x22) !== MEMORY_CARD_SIZE_MBITS) return `memory card header size is ${card.readUInt16BE(0x22)} Mbit, expected 16`;
  return null;
}

// EmulatorJS saves the core's SAVE_RAM as the game's .srm and returns it here.
async function readSaveFile(page) {
  const base64 = await page.evaluate(() => {
    const save = window.EJS_emulator.gameManager.getSaveFile();
    if (!save) return null;
    let binary = '';
    for (let i = 0; i < save.length; i += 0x8000) binary += String.fromCharCode(...save.subarray(i, i + 0x8000));
    return btoa(binary);
  });
  return base64 === null ? null : Buffer.from(base64, 'base64');
}

// True when EmulatorJS's IndexedDB copy of the save matches window.ejsSaveRam.
// The write is asynchronous. The path is window.ejsSavePath, read while the core runs:
// after EmulatorJS's exit handler, getSaveFilePath() returns '' in a PROXY_TO_PTHREAD build.
function isSavePersisted(page) {
  return page.evaluate(async () => {
    const save = window.ejsSaveRam;
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('/data/saves');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const record = await new Promise((resolve) => {
      const request = db.transaction('FILE_DATA', 'readonly').objectStore('FILE_DATA').get(window.ejsSavePath);
      request.onsuccess = () => resolve(request.result);
    });
    db.close();
    // IDBFS stores the file as an Int8Array.
    const stored = record?.contents && new Uint8Array(record.contents.buffer, record.contents.byteOffset, record.contents.length);
    return Boolean(stored) && stored.length === save.length && save.every((byte, index) => byte === stored[index]);
  });
}

// Resolves once IndexedDB holds the core's current save RAM.
async function waitForPersistedSave(page) {
  // getSaveFile rewrites the file and queues another persist, so call it once, not per poll.
  await page.evaluate(() => {
    window.ejsSaveRam = window.EJS_emulator.gameManager.getSaveFile();
    window.ejsSavePath = window.EJS_emulator.gameManager.getSaveFilePath();
  });
  const deadline = Date.now() + SAVE_PERSIST_MS;
  while (Date.now() < deadline) {
    if (await isSavePersisted(page)) return true;
    await page.waitForTimeout(250);
  }
  return false;
}

// Runs EmulatorJS's beforeunload handler and requires IndexedDB to keep the save.
// The check needs the idbfs-keep-saves.js pre-js.
async function checkSaveSurvivesExit(page) {
  // The handler runs once here, as on a user's reload.
  // EmulatorJS runs the handler only while `started` is set.
  // Clearing it stops the real reload from unmounting the folder a second time.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('beforeunload'));
    window.EJS_emulator.started = false;
  });
  // Waits past the 1 s core abort, so every queued persist has run.
  const end = Date.now() + EXIT_SETTLE_MS;
  while (Date.now() < end) {
    if (!(await isSavePersisted(page))) return false;
    await page.waitForTimeout(100);
  }
  return true;
}

// Checks that the save survives EmulatorJS's exit handler and a page reload.
// The exit handler runs once per reload, before the plain page.reload(), as on a user's reload.
// SAVE_RELOADS repeats the reload and requires the same bytes every time.
async function checkSave(page) {
  const hashOf = (card) => createHash('sha256').update(card).digest('hex');
  const before = await readSaveFile(page);
  const problem = memoryCardProblem(before);
  if (problem) {
    console.error(`save check: ${problem}`);
    return false;
  }
  console.log(`save: ${before.length} bytes, valid header, sha256 ${hashOf(before)}`);
  for (let reload = 1; reload <= SAVE_RELOADS; reload += 1) {
    if (!(await waitForPersistedSave(page))) {
      console.error('save check: EmulatorJS did not persist the save file to IndexedDB');
      return false;
    }
    if (!(await checkSaveSurvivesExit(page))) {
      console.error(`save check: the save was lost from IndexedDB after EmulatorJS's exit handler (before reload ${reload})`);
      return false;
    }
    await page.reload();
    await page.waitForFunction(() => window.ejsGameStarted === true, null, { timeout: BOOT_TIMEOUT_MS });
    const after = await readSaveFile(page);
    const afterProblem = memoryCardProblem(after);
    if (afterProblem) {
      console.error(`save check after reload ${reload}: ${afterProblem}`);
      return false;
    }
    console.log(`save after reload ${reload}: sha256 ${hashOf(after)}`);
    if (!before.equals(after)) {
      console.error(`save check: the memory card changed across reload ${reload}`);
      return false;
    }
  }
  return true;
}

const describeExtent = (extent) =>
  `${extent.width}x${extent.height}, ${extent.across === null ? 'all black' : `non-black extent ${extent.across.toFixed(2)} x ${extent.down.toFixed(2)}`}`;

// RetroArch's readback redraws the cached frame outside retro_run. GL state that Dolphin leaks into that
// draw shows up here as a black or clipped picture, or a canvas left black.
async function checkScreenshotReadback(page, browser, canvasShot) {
  const reference = await pictureExtent(browser, canvasShot, NON_BLACK_SUM);
  console.log(`readback reference (canvas capture): ${describeExtent(reference)}`);
  if (reference.across === null) {
    console.error('screenshot readback check: the canvas capture is black, nothing to compare with');
    return false;
  }
  let problem = 'no readback taken';
  for (let attempt = 1; attempt <= READBACK_ATTEMPTS; attempt += 1) {
    if (attempt > 1) await page.waitForTimeout(READBACK_GAP_MS);
    const base64 = await withDeadline(page.evaluate(async () => {
      const data = await window.EJS_emulator.gameManager.screenshot();
      if (!data?.length) return null;
      let binary = '';
      for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
      return btoa(binary);
    }), CHECK_DEADLINE_MS, 'screenshot readback');
    if (base64 === null) {
      problem = 'screenshot() returned no data';
      console.log(`readback ${attempt}/${READBACK_ATTEMPTS}: ${problem}`);
      continue;
    }
    const extent = await pictureExtent(browser, Buffer.from(base64, 'base64'), NON_BLACK_SUM);
    console.log(`readback ${attempt}/${READBACK_ATTEMPTS}: ${describeExtent(extent)}`);
    if (extent.across === null) problem = 'blank (all black)';
    else if (extent.across < reference.across * READBACK_MIN_EXTENT || extent.down < reference.down * READBACK_MIN_EXTENT) {
      problem = `clipped (extent ${extent.across.toFixed(2)} x ${extent.down.toFixed(2)} against the canvas's ${reference.across.toFixed(2)} x ${reference.down.toFixed(2)})`;
    } else {
      problem = null;
      break;
    }
  }
  if (problem) {
    console.error(`screenshot readback check failed: no readback in ${READBACK_ATTEMPTS} attempts was a full picture, last was ${problem}`);
    return false;
  }
  const after = await pictureExtent(browser, await page.locator('#game canvas').first().screenshot(), NON_BLACK_SUM);
  console.log(`canvas after readback: ${describeExtent(after)}`);
  if (after.across === null) {
    console.error('screenshot readback check failed: the canvas is black after the readback');
    return false;
  }
  return true;
}

async function matchesReference(browser, screenshot) {
  const difference = await blockMeanDifference(browser, screenshot, await readFile(referencePng));
  console.log(`reference ${referencePng}: block mean difference ${difference?.toFixed(3) ?? 'size mismatch'} (max ${REFERENCE_MAX_DIFF})`);
  const isMatch = difference !== null && difference <= REFERENCE_MAX_DIFF;
  if (!isMatch) console.error('screenshot does not match the reference');
  return isMatch;
}

function noPageErrors(phase, raised = pageErrors) {
  const errors = raised.filter((text) => !IGNORED_PAGE_ERRORS.some((pattern) => pattern.test(text)));
  if (errors.length) console.error(`page errors during ${phase}:\n${errors.join('\n')}`);
  return errors.length === 0;
}

// Keeps the page running, then checks errors, frame progress and timer responsiveness.
async function runSoak(page) {
  await page.evaluate(() => {
    window.timerLag = { max: 0, ticks: 0 };
    let last = performance.now();
    setInterval(() => {
      const now = performance.now();
      window.timerLag.max = Math.max(window.timerLag.max, now - last - 50);
      window.timerLag.ticks += 1;
      last = now;
    }, 50);
  });
  const readFrame = () => page.evaluate(() => window.EJS_emulator?.gameManager?.getFrameNum?.() ?? null);
  const frameBefore = await readFrame();
  await page.waitForTimeout(RUN_SECONDS * 1000);
  const frameAfter = await readFrame();
  const lag = await page.evaluate(() => window.timerLag);
  console.log(`soak ${RUN_SECONDS}s: frames ${frameBefore} -> ${frameAfter} (${((frameAfter - frameBefore) / RUN_SECONDS).toFixed(1)} fps); 50 ms timer max lag ${Math.round(lag.max)} ms over ${lag.ticks} ticks`);
  let ok = true;
  if (!noPageErrors('run')) ok = false;
  if (typeof frameBefore !== 'number' || typeof frameAfter !== 'number' || frameAfter <= frameBefore) {
    console.error('emulator frame count did not advance');
    ok = false;
  }
  if (!lag.ticks) {
    console.error('page timers did not run');
    ok = false;
  }
  return ok;
}

// A frozen page never answers page.evaluate, so checks fail at a deadline instead of hanging.
const CHECK_DEADLINE_MS = 30000;
const RSS_SAMPLE_MS = 500;
function withDeadline(promise, ms, label) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} did not finish in ${ms} ms; the page may be frozen`)), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

// The page listener stays across reloads, so it also catches errors on the reloaded pages.
async function checkSaveAndErrors(page) {
  const firstError = pageErrors.length;
  const saved = await withDeadline(checkSave(page), SAVE_RELOADS * (SAVE_PERSIST_MS + BOOT_TIMEOUT_MS) + CHECK_DEADLINE_MS, 'save check');
  return noPageErrors('save check and reload', pageErrors.slice(firstError)) && saved;
}

// Boots the game, then runs the checks the environment asks for. Returns the exit code.
async function runGameChecks(page, browser) {
  await page.waitForFunction(() => window.ejsGameStarted === true, null, { timeout: BOOT_TIMEOUT_MS });
  console.log(`peak browser RSS until game start ${(peakRssKb / 1024).toFixed(0)} MiB`);
  await page.waitForTimeout(SETTLE_MS);

  const screenshot = await page.locator('#game canvas').first().screenshot({ path: join(outDir, 'screenshot.png') });
  const distinctColors = await countDistinctColors(browser, screenshot);
  console.log(`game started; distinct colors in screenshot: ${distinctColors}`);
  const canvasSize = await page.evaluate(() => {
    const canvas = document.querySelector('#game canvas');
    return `${canvas.width}x${canvas.height} (css ${canvas.clientWidth}x${canvas.clientHeight})`;
  });
  console.log(`canvas buffer ${canvasSize}`);
  const nullVideo = await isNullVideoDeclared(page);
  let exitCode = distinctColors >= MIN_DISTINCT_COLORS || nullVideo ? 0 : 1;
  if (exitCode) console.error('screenshot looks blank');
  await pressKeys(page);
  const checks = [
    [expectAudio, () => withDeadline(checkAudio(page), CHECK_DEADLINE_MS, 'audio check')],
    [expectVolume, () => withDeadline(checkVolume(page), CHECK_DEADLINE_MS, 'volume check')],
    [expectJit, () => withDeadline(checkJit(page), JIT_WINDOW_MS + CHECK_DEADLINE_MS, 'JIT check')],
    [referencePng, () => matchesReference(browser, screenshot)],
    [RUN_SECONDS > 0, () => withDeadline(runSoak(page), RUN_SECONDS * 1000 + CHECK_DEADLINE_MS, 'run')],
    [!nullVideo, () => withDeadline(checkScreenshotReadback(page, browser, screenshot), READBACK_ATTEMPTS * (READBACK_GAP_MS + CHECK_DEADLINE_MS) + CHECK_DEADLINE_MS, 'screenshot readback check')],
    [expectSave, () => checkSaveAndErrors(page)],
  ];
  for (const [isWanted, run] of checks) {
    if (isWanted && !(await run())) exitCode = 1;
  }
  return exitCode;
}

await mkdir(outDir, { recursive: true });
const server = startServer(dirname(resolve(romFile)));
// Firefox has no WebGL2 in plain headless mode.
// Run it under xvfb-run with LIBGL_ALWAYS_SOFTWARE=1 and force WebGL on.
// media.cubeb.sandbox=false turns off sandboxed audio IPC, which fails here.
// Under xvfb the AudioContext still stays suspended.
const FIREFOX_PREFS = {
  'webgl.force-enabled': true,
  'webgl.enable-webgl2': true,
  'media.cubeb.sandbox': false,
  'media.autoplay.default': 0,
  'media.autoplay.blocking_policy': 0,
  'media.autoplay.block-webaudio': false,
};
function launchBrowser() {
  if (browserName === 'firefox') {
    return firefox.launch({ headless: true, executablePath: firefoxExecutable, firefoxUserPrefs: FIREFOX_PREFS });
  }
  return chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required'],
  });
}
let peakRssKb = 0;
const rssSampler = setInterval(() => {
  try {
    peakRssKb = Math.max(peakRssKb, browserRssKb(server.child.pid));
  } catch {}
}, RSS_SAMPLE_MS);
const consoleLines = [];
const pageErrors = [];
let browser;
let exitCode = 1;
try {
  const baseUrl = await server.ready;
  browser = await launchBrowser();
  const page = await (await browser.newContext({ viewport: { width: 1024, height: 768 } })).newPage();
  if (expectAudio || expectVolume) await page.addInitScript(AUDIO_PROBE, expectAudio);
  page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`));
  page.on('pageerror', (error) => {
    consoleLines.push(`[pageerror] ${error.stack || error.message}`);
    pageErrors.push(error.stack || error.message);
  });
  page.on('requestfailed', (request) => consoleLines.push(`[requestfailed] ${request.url()}`));
  page.on('crash', () => consoleLines.push('[crash] the page crashed'));

  const romUrl = `/roms/${encodeURIComponent(basename(romFile))}`;
  const optionParams = coreOptions.map(([key, value]) => `&opt.${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('');
  const debugParam = process.env.EJS_DEBUG === '1' ? '&debug=1' : '';
  const pageUrl = `${baseUrl}/?core=${encodeURIComponent(core)}&rom=${encodeURIComponent(romUrl)}${optionParams}${debugParam}`;
  const pageStart = Date.now();
  await page.goto(pageUrl);
  // The value is fixed when the document is created, so one read after load is enough.
  if (!(await page.evaluate(() => window.crossOriginIsolated))) {
    throw new Error('page is not cross-origin isolated (check the Cross-Origin-Opener-Policy and Cross-Origin-Embedder-Policy headers)');
  }
  if (expectBootFailure) {
    exitCode = (await checkBootFailure(page, pageStart)) ? 0 : 1;
    await page.screenshot({ path: join(outDir, 'boot-failure.png'), timeout: CHECK_DEADLINE_MS }).catch(() => {});
  } else {
    exitCode = await runGameChecks(page, browser);
  }
} catch (error) {
  exitCode = 1;
  console.error(`boot failed: ${error.message}`);
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(outDir, 'failure.png') }).catch(() => {});
} finally {
  await writeFile(join(outDir, 'console.log'), `${consoleLines.join('\n')}\n`);
  const glErrors = consoleLines.filter((line) => GL_ERROR_PATTERN.test(line));
  if (failOnGlErrors && glErrors.length) {
    console.error(`${glErrors.length} GL error messages in the console, first:\n${glErrors.slice(0, 5).join('\n')}`);
    exitCode = 1;
  }
  clearInterval(rssSampler);
  console.log(`peak browser RSS ${(peakRssKb / 1024).toFixed(0)} MiB (process tree, sampled every ${RSS_SAMPLE_MS} ms)`);
  await browser?.close();
  server.child.removeAllListeners('exit');
  server.child.kill();
}
process.exit(exitCode);
