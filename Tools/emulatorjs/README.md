# EmulatorJS core packaging

Packages a libretro core archive for EmulatorJS 4.2.3 and serves a test page.
Requires `mise` with the Emscripten SDK (`emsdk`) 3.1.74, `7z`, `git`, and `node`.

Pinned RetroArch: `EmulatorJS/RetroArch` at `31ccb892522a7b0e914dc71731f0834c6495a218`
(set in `env.sh`). Output goes to `OUT_DIR` (default `${XDG_CACHE_HOME:-$HOME/.cache}/dolphin-emulatorjs/out`); clones go to
`DEPS_DIR` (default `${XDG_CACHE_HOME:-$HOME/.cache}/dolphin-emulatorjs/deps`). Both defaults live in
`paths.mjs`, outside the repository; set `OUT_DIR` / `DEPS_DIR` to override.
`serve.mjs` and `boot-test.mjs` serve cores from the same `OUT_DIR`, so set it to the one you built into.
The server logs each served core with its size and build time.

## Build and package a core

```sh
Tools/emulatorjs/build-core.sh <core-archive.a> <name>
# example: Tools/emulatorjs/build-core.sh path/to/dolphin_libretro_emscripten.a dolphin
```

Writes `$OUT_DIR/cores/<name>-thread-wasm.data` and `$OUT_DIR/cores/reports/<name>.json`.
Environment: `PTHREAD_POOL_SIZE` (32), `STACK_SIZE` (8388608), `INITIAL_HEAP` (536870912),
`HAVE_CHD` (0), `HAVE_AL` (0), `AUDIO` (rwebaudio or none), `ASYNC` (0), `CORE_EXTENSIONS`
(comma list), `CORE_SAVE_EXT` (srm), `EXTRA_EMCC_FLAGS` (extra emcc flags for this core only; becomes
`EMCC_CFLAGS` for the RetroArch make, and `build-dolphin.sh` sets it).

## Build the Dolphin core (GameCube extensions only)

```sh
Tools/emulatorjs/build-dolphin.sh [emscripten-build-dir]   # default $OUT_DIR/build/dolphin/emcc
```

Runs `Tools/emscripten/build-libretro.sh` into that dir, then `build-core.sh` with `INITIAL_HEAP=1073741824`
and core name `dolphin`. Also writes `$OUT_DIR/dolphin-sys.zip`.

Extensions are the GameCube formats (elf, dol, gcm, iso, tgc, ciso, gcz, rvz, wia).
Wii formats (wbfs, wad) are not offered. `m3u` is left out on purpose.
When a core lists m3u or cue, EmulatorJS 4.2.3 replaces the loaded file with generated `<name>-0.cue`.
Dolphin cannot boot that file.

System zip layout: `dolphin-emu/Sys/...` (the allowlist below, from `Data/Sys`), with no directory entries (`zip -r -D`).
A directory entry makes the EmulatorJS file writer throw an uncaught `ErrnoError` and the game never starts.
The page maps it with `EJS_externalFiles = { '/home/web_user/retroarch/system/': '/system.zip' }`; the
trailing-slash key means "extract the archive into this directory".

The zip holds only what a GameCube boot reads: `GC/`, `GameSettings/`, `Shaders/`, `codehandler.bin` and the
on-screen display (OSD) font (`Resources/OSD_Font.ttf` and its copyright file), plus `dolphin-emu/NOTICE` ([NOTICE](NOTICE) lists the
licences). Themes, flags, title databases and `Wii/` are left out: 2,642 entries and 3.28 MB became 1,945 entries
and 1.19 MB.

Core output URLs EmulatorJS requests (serve.mjs overlays `$OUT_DIR` on the data dir):
`/cores/<name>-thread-wasm.data` and `/cores/reports/<name>.json`. A missing file 404s, and EmulatorJS
falls back to its content delivery network (CDN).

Audio: Dolphin pushes samples from its central processing unit (CPU) thread.
The EmulatorJS audio driver (rwebaudio) runs on the page thread; its functions are proxied there.
The core queues samples from other threads (Emscripten only) and `retro_run` drains them.

### Threads (`PROXY_TO_PTHREAD`)

`build-dolphin.sh` builds with `PROXY_TO_PTHREAD=1` by default (`PROXY_TO_PTHREAD=0` builds the old layout).
RetroArch, `retro_run`, Dolphin's GPU loop and WebGL then run on a worker thread ("program thread"), and
the page thread only handles input, audio and EmulatorJS's own UI. A slow frame no longer freezes the page.

- `patches/retroarch-worker-thread.patch` starts the program thread from `main()` with the canvas
  transferred as an `OffscreenCanvas`. Chrome needs the page thread free while a worker creates its WebGL
  context, so the thread starts at `postRun` (before EmulatorJS's first export calls) and creates the
  context once, keeping it for the page's lifetime. When Chrome composites without a GPU, a worker's
  first presented frame needs the page thread too, so the thread also draws once and then waits for
  `callMain` on its event loop, which lets that frame out before the first export call.
  EmulatorJS gets the module only after that first frame, so a page that already has the game can't call an
  export first.
- EmulatorJS calls exports such as `get_core_options` synchronously. `proxy-exports.js` points them at
  `ejs_proxy_*` wrappers that run the call on the program thread between frames. Calls that return nothing
  (such as `setVariable`) do not wait. Calls that return a value wait up to 20 s before the first frame, 5 s
  for save states and save files and 250 ms otherwise, then use the last answer and log a warning, so a
  stalled program thread can't freeze the page. The program thread's loop uses its own `setImmediate`,
  so it never needs the page thread to keep running.
- Frames run back to back: the program thread does not wait for the page's `requestAnimationFrame`.
  Dolphin's emulation speed defaults to 100% in the browser, so the core paces itself, and the emulated CPU
  is paused between `retro_run` calls, so any wait there was lost game time (about a quarter of the speed
  in headless Chrome). While the page is hidden, the thread idles.
- RetroArch writes `/screenshot.png` under another name and renames it, because EmulatorJS reads the file
  from the page thread as soon as it exists.

## Speed

The core prints a `[dolphin-perf]` line to the browser console every 5 s: game speed against full speed
(emulated time against real time, and the video fields per second that makes), `retro_run` calls per second and their length, the
GPU loop's share and how much of it was work rather than waiting for the CPU thread, how often it ran out of
time, how many new and repeated frames it handed to the frontend per second, and which thread runs it.
It ends with `WebGL context lost` or `GL error 0x....` when that is the state at that moment, which
tells why a picture stays black while the game runs, and with the core's commit, which tells a cached
old core from the current one. The line goes straight to the
console, so it shows without EmulatorJS's debug mode.

A second line, `[dolphin-perf] cpu thread per second: ...`, says where the emulated CPU's time went:
milliseconds in the game's own code and the emulated CPU cycles that bought (with the cycles skipped as idle),
milliseconds in timed events (video, audio, disc) and in translating blocks,
how many blocks the run loop entered and what share the interpreter ran, how often translated code
called the interpreter or left the fast memory path, and which instructions it sent to the interpreter most.
Time the CPU thread spends blocked inside a block, such as on a full FIFO, counts as game code.

`perf-bench/` is a small GameCube program that loads the CPU (integer, memory and paired-single work) and the
graphics pipe (3,000 triangles a frame) like a game. Build it with devkitPPC (`perf-bench/build.sh <out-dir>`,
for example in the `devkitpro/devkitppc` container). The `EmulatorJS core speed` workflow
(`.github/workflows/emulatorjs-perf.yml`) builds it and both thread layouts, runs it and `gxtest.dol` for 60 s each in headless
Chrome and lists the `[dolphin-perf]` lines in the job summary. The runners render with SwiftShader, so compare
the layouts with each other, not with a browser on a real GPU.

## Make a release

`.github/workflows/emulatorjs-release.yml` builds, packages and publishes the core:

- **Nightly:** every push to `emulatorjs-core` publishes the prerelease `2612-nightly.<commit>`.
- **Numbered:** in the GitHub web page, open Actions, choose "EmulatorJS core release" and choose "Run workflow"
  on `emulatorjs-core`. It publishes `2612-rw.<number>`. An empty number takes the next one.

`2612` is the Dolphin release the branch is based on. The workflow reads it from the branch's history, so
merging a newer Dolphin release changes it and restarts the numbers at 1.

It never replaces published files, because rom-weaver pins their checksums. It does not run the boot test.
Pushing a tag does not start it.

By hand:

For a maintainer. Commit first, so the printed source commit matches the binaries.

```sh
export OUT_DIR="$(node Tools/emulatorjs/paths.mjs out)"
Tools/emulatorjs/build-dolphin.sh                                   # build the core and dolphin-sys.zip
SYSTEM_ZIP="$OUT_DIR/dolphin-sys.zip" EJS_DATA_DIR=... PLAYWRIGHT_DIR=... \
  Tools/emulatorjs/boot-test.mjs dolphin <rom-file> <test-out-dir>  # gate, with the gate run's checks
Tools/emulatorjs/package-release.sh "$OUT_DIR" "$OUT_DIR/release"   # copies assets, writes SHA256SUMS
git tag <tag> && git push <remote> <tag>
gh release create <tag> "$OUT_DIR"/release/* --repo rom-weaver/dolphin
```

`package-release.sh` copies `dolphin-thread-wasm.data`, `dolphin.json`, `dolphin-sys.zip`, `NOTICE` and
`THIRD_PARTY_NOTICES` flat into the release directory. It also writes `SOURCE`, which names the source commit, and
`SHA256SUMS`. It stops when:

- an input is missing;
- tracked files have uncommitted changes;
- the release directory holds an input.

It uses no network. Build from the packaged commit; the script cannot check which commit built the binaries.

`OUT_DIR` is the build output directory (see the top of this file). Update `THIRD_PARTY_NOTICES` when `Externals/` or
the pinned RetroArch changes.

## Disc size

Prefer RVZ (compressed) over a raw ISO. EmulatorJS downloads the whole file into one array and
writes it into the in-memory file system (MEMFS), so the file is held in browser memory for the whole session.
`memfs-own-disc.js` (a core `--pre-js` added by `build-dolphin.sh`) makes MEMFS keep that array for files of
16 MiB or more instead of copying it with `.slice()`. That saves one full copy.

Peak resident set size (RSS) of the Chromium process tree, sampled every 0.5 s.
Measured from browser launch to game start.
The disc is sparse and synthetic: magic at 0x1C, ID GXTE01. Such a disc never boots (see [Boot failures](#boot-failures)).
The runs asked for `dolphin_renderer=Null`, which a release build drops, so the renderer was the default Hardware.
The figures are Chromium only.

| disc | peak RSS |
|---|---|
| gxtest.dol (baseline) | 0.95 GiB at start, 1.40 GiB after a 20 s soak |
| 500 MB | 1.26 GiB |
| 1.4 GB | 2.44 GiB |

The 1.4 GB case still needs about 2.4 GiB. A page that also keeps the disc as a Blob needs more.

## Test discs

Not in the repository. Fetch them into `~/.cache/agents/fixtures/<name>/`, which has a `README.txt` with the URL and licence.
The first is the 240p Test Suite GX GameCube build (GPL-2.0, Artemio Urbina).
The second is a Swiss release ISO (emukidid/swiss-gc, GPL-2.0).
Both are untrusted data.

## Proof core: the NES `fceumm` fork (`fceumm_local`)

```sh
Tools/emulatorjs/build-fceumm.sh
```

## Serve

```sh
EJS_DATA_DIR=/path/to/emulatorjs/4.2.3/data Tools/emulatorjs/serve.mjs --port 8080 --rom-dir <dir>
# http://127.0.0.1:8080/?core=<name>&rom=/roms/<file>[&opt.<key>=<value>...]
```

`--system-zip <file>` (or `SYSTEM_ZIP`) serves the file at `/system.zip` and sets `EJS_externalFiles`.
`opt.<key>=<value>` query pairs become `EJS_defaultOptions`. The test page always sets
`EJS_disableLocalStorage = true`. Without it, EmulatorJS does not apply `EJS_defaultOptions` before the core
loads. The core then starts with its own defaults.

## Headless boot test

```sh
EJS_DATA_DIR=/path/to/emulatorjs/4.2.3/data PLAYWRIGHT_DIR=/path/to/dir-with-node_modules \
  Tools/emulatorjs/boot-test.mjs <name> <rom-file> <out-dir>
```

Writes `screenshot.png` and `console.log` to `<out-dir>`.
Exits non-zero if the game-start event does not fire or the screenshot is blank.
`EXPECT_AUDIO=1` also checks the audio path (running context, clock advancing, sample batches arriving).
`EXPECT_VOLUME=1` checks that EmulatorJS's volume and mute drive the core's audio gain node
(`Module.AL.currentCtx.sources[0].gain`). The start value equals EmulatorJS's volume, or 0 when it starts muted.
Volume 0, volume 0.5 and mute read back 0, 0.5 and 0.
It also checks that the core's buffer sources connect to that gain.
It also checks that the gain connects to the output.
The test page sets `window.EJS_disableLocalStorage = true`, which core options from `EJS_defaultOptions` need.
EmulatorJS then saves no settings there, so volume and mute reset on every reload.
A page that keeps settings keeps them across reloads.
With no buffer sources, it reports routing as unverified instead of failing.
`EXPECT_AUDIO_PEAK=1` (with `EXPECT_AUDIO=1`) also requires a nonzero sample peak.
The title must make sound; gxtest is silent. `KEYS=wait=2000,ArrowDown,z` presses keys after game start
(EmulatorJS maps Enter to Start, arrows to the D-pad, `z` to A and `x` to B).
The run ends with `peak browser RSS`, the process tree sampled every 0.5 s (also printed at game start).
`SYSTEM_ZIP=<file>` and `CORE_OPTIONS=key=value,key=value` pass the system zip and core options to the page
(a `Null` value skips the blank-screenshot check only when the core declares `Null` for that option.
A debug build does; a release build does not, see [Boot failures](#boot-failures)). The declared values come from
`EJS_emulator.gameManager.getCoreOptions()`, EmulatorJS 4.2.3's core option list. `RUN_SECONDS=<n>` (default 0, off) keeps the page
running n seconds after game start. It fails on any page error except the Wake Lock denial. It also fails
when the emulator frame count does not advance or page timers stop. It logs the frames per second and the max lag
of a 50 ms timer.
`REFERENCE_PNG=<file>` compares the canvas screenshot with a reference image.
The metric uses 8x6 block averages. It is the mean absolute R, G and B difference on a 0-255 scale.
Moving objects and filtering differences count little. Cropping, zoom and misplacement count a lot.
It fails above `REFERENCE_MAX_DIFF` (default 20) or when the image sizes differ.
The gxtest.dol test animates, so references are approximate.
`reference/gxtest-software.png` is the Software renderer's frame of gxtest.dol at 1024x768.
The check catches framing, cropping and large color changes, not missing details.

Every normal boot also checks RetroArch's screenshot readback, `EJS_emulator.gameManager.screenshot()`.
`EXPECT_BOOT_FAILURE=1` and a Null video core skip it. It makes up to 3 calls, 2 s apart, and passes on the first full picture.
A full picture is not black, and its non-black extent (R+G+B above 24) reaches 0.9 of the canvas capture's.
Extents are fractions of the image width and height, so image size and animation do not matter.

After the readback, the canvas must still show a picture. GL state that Dolphin leaks into the readback's redraw
turns the picture black or clips it. The first readback can be black for an unknown reason, so the check retries.

`FAIL_ON_GL_ERRORS=1` fails when any console message contains `WebGL:`, `WebGL warning:`, `WebGL error:`,
`GL_INVALID` or `INVALID_`.
Accepted values are 0 (default) and 1.

`EJS_DEBUG=1` turns on EmulatorJS debug mode, so the core's other log lines reach `console.log` in the out dir. `CHROMIUM_EXECUTABLE=<path>` runs that Chrome instead of Playwright's download.

### Firefox

`BROWSER=firefox` (default `chromium`; other values exit 2) runs the test in Firefox through Playwright.
Set `FIREFOX_EXECUTABLE` to the firefox binary. Plain headless Firefox has no WebGL2, so run it under
`xvfb-run -a` with software GL (the browser stays headless, no window shows):

```sh
BROWSER=firefox FIREFOX_EXECUTABLE=/path/to/firefox LIBGL_ALWAYS_SOFTWARE=1 \
  xvfb-run -a Tools/emulatorjs/boot-test.mjs <name> <rom-file> <out-dir>
```

The harness sets the prefs `webgl.force-enabled`, `webgl.enable-webgl2` and `media.cubeb.sandbox=false`,
and the `media.autoplay.*` prefs.
With these prefs under xvfb, the AudioContext still stays `suspended` (no sample batches, no buffer sources).
So `EXPECT_AUDIO=1` fails under Firefox.
Firefox reports WebGL problems as `WebGL warning:` lines, which the OpenGL error match covers.

`EXPECT_JIT=1` fails unless the WebAssembly JIT (`dolphin_cpu_core=6`, the web default) is alive. It reads the
core's `gcw_jit_stat` counters (modules installed, blocks translated, modules rejected) from the page and waits up to
30 s for the first module. It fails when none was installed, no block was translated, or any module was rejected.
The counters live in shared memory, so the check does not depend on which pthread worker runs the CPU thread
(a busy CPU thread cannot answer `worker.evaluate`). Accepted values are 0 (default) and 1.
The Node smoke (`Tools/emscripten/smoke`) applies the same rule when the CPU core is 6.

Dolphin gate run (Hardware renderer, the one a release build runs).
Under Firefox, omit `EXPECT_AUDIO` (see [Firefox](#firefox)); the volume check then reports routing as unverified:

```sh
EJS_DATA_DIR=... PLAYWRIGHT_DIR=... SYSTEM_ZIP=$OUT_DIR/dolphin-sys.zip \
  REFERENCE_PNG=Tools/emulatorjs/reference/gxtest-software.png FAIL_ON_GL_ERRORS=1 EXPECT_AUDIO=1 \
  EXPECT_JIT=1 EXPECT_VOLUME=1 EXPECT_SAVE=1 RUN_SECONDS=20 \
  Tools/emulatorjs/boot-test.mjs dolphin gxtest.dol <out-dir>
```

### Boot failure regression

`EXPECT_BOOT_FAILURE=1` (0 or 1) checks that a disc that cannot boot is reported.
The report is `window.EJS_dolphinBootFailure` or a `DOLPHIN_BOOT_FAILED: ` console line.
A report passes only before game start or within 60 s after it.
The on-page message (`.ejs_message`, read from the DOM) must show the same text.
The page must still answer afterwards.
The core gives up 30 s after its first `retro_run`, which follows game start; the window is twice that.
A page that neither starts nor reports fails after `BOOT_TIMEOUT_MS`.
The mode fails, with the cause, when the game starts normally or nothing is reported.
A frozen page or a core without the report counts as nothing reported.
The audio, volume, WebAssembly JIT, save, reference, OpenGL error, soak and key settings do not apply.
Combining any of them with this mode is a usage error (exit 2).

A small bad disc needs no real game: a sparse GameCube image with the magic `0xC2339F3D` at 0x1C, a game ID, and zeros
elsewhere. Write it in a scratch directory:

```sh
truncate -s 1M bad.iso
printf 'GXTE01' | dd of=bad.iso conv=notrunc
printf '\302\063\237\075' | dd of=bad.iso bs=1 seek=$((0x1c)) conv=notrunc
EXPECT_BOOT_FAILURE=1 SYSTEM_ZIP=$OUT_DIR/dolphin-sys.zip ... Tools/emulatorjs/boot-test.mjs dolphin bad.iso <out-dir>
```

Run it against a good disc such as gxtest.dol and it must fail. A base core without the report never reports, so
it fails too.

## WebAssembly JIT (CPU core)

On Emscripten the CPU core defaults to `WasmJit` (`dolphin_cpu_core=6`, "WebAssembly JIT (Recommended)").
It is ported from gamecube-webgpu (`Source/Core/Core/PowerPC/WasmJit/`).
The port is clang-formatted, so a plain diff against upstream is noisy.
Format upstream's `src/WasmJit.cpp` with `Source/.clang-format` first, from the repository root:

```sh
git -C <gamecube-webgpu> show 833644c0581bdfa31dde738074c3b977d511468f:src/WasmJit.cpp \
  | uvx --from clang-format==19.1.7 clang-format --style=file:Source/.clang-format --assume-filename=WasmJit.cpp \
  | diff -u - Source/Core/Core/PowerPC/WasmJit/WasmJit.cpp
```

`dolphin_cpu_core=5` selects Cached Interpreter.

Hot blocks are translated into WebAssembly modules.
The CPU thread instantiates each module synchronously and adds its functions to the function table.
The final link therefore needs `-sALLOW_TABLE_GROWTH=1`, which `build-dolphin.sh` and the smoke set.
The modules import the C++ helpers by function pointer, never by export name.
Optimized links (`-O3` in the RetroArch Makefile) minify the Wasm export names.

Each module carries a `metadata.code.branch_hint` section that marks the main-RAM side of every load and store as the usual one.
Engines that read it (Chrome does) keep the rare side out of the hot path; others ignore the section.
Accesses outside main RAM (locked cache, graphics FIFO, BAT-mapped memory, hardware registers) take one helper call.
The `BRANCH_HINTS`, `MEMORY_HELPER`, `HELPER_EXC` and `LOCAL_NPC` switches in `WasmJit.cpp` turn these paths off for bisecting.

Translated floating point code simplifies Dolphin's behavior in four ways:

- Floating-point status and control register (FPSCR) result and exception flags are not updated.
- `a*c+b` is not fused.
- NaN payloads follow WebAssembly rules.
- Single-precision multiply does not pre-round its operand to 25 bits.

Instructions without an inline translation use the exact interpreter function.

`build-and-run.sh` takes core options as its fourth argument: `build-and-run.sh <build-dir> <game> 300 dolphin_cpu_core=5`.
It passes them to the Node smoke as the fifth argument.
`gcw_jit_stat(0..3)` counts instances, installed modules, translated blocks and rejected modules.
The smoke prints these counts and fails when the JIT translates no block or rejects a module.
`EXPECT_JIT=1` does the same check in the browser.

## Memory card

In the web build, slot A is a 2 MiB (251-block) card.
It lives in a static buffer in the core (`LibretroMemoryCard`).
Slot B keeps the stock memory card behavior.
Native libretro builds keep the stock card files and report no save RAM.

The core exposes the buffer as `RETRO_MEMORY_SAVE_RAM`.
EmulatorJS saves it as `<game>.srm` in IndexedDB's `/data/saves`.
EmulatorJS loads the file before the game runs.
The core creates the card when emulation starts, after the frontend has loaded the `.srm`.

The core formats the buffer only if it holds no card (all 0x00 or 0xFF).
It uses Shift JIS for NTSC-J discs and Windows-1252 otherwise.
Any other content stays as-is, even with a damaged header.
Games report that card themselves.
A bad checksum never erases saves.

`EXPECT_SAVE=1` (0 or 1) makes `boot-test.mjs` check the save.
It reads the save through `EJS_emulator.gameManager.getSaveFile()` and requires 2 MiB with valid header checksums.
It waits until EmulatorJS has written the save to IndexedDB.
It dispatches `beforeunload`, so EmulatorJS's exit handler runs.

IndexedDB must still hold the same bytes 3 s later.
The check runs every time, so a missing guard always fails.
It then does a plain `page.reload()` and requires the same bytes.
`SAVE_RELOADS=<n>` (default 1) repeats the reload.
It also fails on any page error from the save check through the reloads.
The Wake Lock denial is ignored.
EmulatorJS's exit handler runs once per reload.
The check clears `EJS_emulator.started` after running it.
The real reload then does not run it again on the unmounted folder.

EmulatorJS 4.2.3 unmounts `/data/saves` on `beforeunload`.
Its final save queues a persist in Emscripten's IndexedDB filesystem (IDBFS).
The persist then reconciles against the emptied path.
That deletes every stored save.
A reload or tab close then loses the card whenever the delete commits first.

`idbfs-keep-saves.js` (a core `--pre-js`) fixes this.
Its `FS.unmount` wrapper writes the mount's files to IndexedDB from a snapshot taken first.
Later persists for that mount do nothing.

## Worker crashes and audio

Worker crashes: `patches/retroarch-export-thread-crashed.patch` exports `__emscripten_thread_crashed`.
A pthread exception then shows the real error instead of a `ReferenceError`.

Audio driver and its limits: see [AUDIO.md](AUDIO.md).

## Boot failures

A disc that cannot boot (corrupt or zeroed apploader) ends the core with a RetroArch SHUTDOWN.
RetroArch drops its own notice on SHUTDOWN. The web build shows the message through EmulatorJS
(`EJS_emulator.displayMessage`) for 60 s. It also sets `window.EJS_dolphinBootFailure` to the message text
and logs a `console.error` line `DOLPHIN_BOOT_FAILED: <message>`.

A boot that ends inside the core reports as soon as the emu thread has ended
("Dolphin could not start this game..."). On web only, a thread still running guest code gets a 30 s deadline
("Dolphin did not finish starting this game within 30 seconds."); that thread is detached, not stopped.
Native builds have no deadline. A plain `boot-test.mjs` run still reports "game started" for such a disc;
use `EXPECT_BOOT_FAILURE=1` (see [Boot failure regression](#boot-failure-regression)).

RetroArch keeps a core option value only if the core lists it. Any other value in `EJS_defaultOptions` is dropped,
and the default is used. A release web build leaves Software, Null, async audio and fastmem out of that list.
So `CORE_OPTIONS` cannot select them on web, and the gate above runs Hardware.

Software and Null are listed in `_DEBUG`/`DEBUGFAST` builds. Async audio and fastmem are never listed on web.
