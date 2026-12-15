# EmulatorJS core packaging

Packages a libretro core archive for EmulatorJS 4.2.3 and serves a test page.
Requires `mise` with the Emscripten SDK (`emsdk`) 3.1.74, `7z`, `git`, and `node`.

Pinned RetroArch: `EmulatorJS/RetroArch` at `31ccb892522a7b0e914dc71731f0834c6495a218`
(set in `env.sh`). Output goes to `OUT_DIR` (default `${XDG_CACHE_HOME:-$HOME/.cache}/dolphin-emulatorjs/out`); clones go to
`DEPS_DIR` (default `${XDG_CACHE_HOME:-$HOME/.cache}/dolphin-emulatorjs/deps`). Both defaults live in
`paths.mjs`, outside the repository; set `OUT_DIR` / `DEPS_DIR` to override.

## Build and package a core

```sh
Tools/emulatorjs/build-core.sh <core-archive.a> <name>
# example: Tools/emulatorjs/build-core.sh path/to/dolphin_libretro_emscripten.a dolphin
```

Writes `$OUT_DIR/cores/<name>-thread-wasm.data` and `$OUT_DIR/cores/reports/<name>.json`.
Environment: `PTHREAD_POOL_SIZE` (32), `STACK_SIZE` (134217728), `INITIAL_HEAP` (536870912),
`HAVE_CHD` (0), `HAVE_AL` (0), `AUDIO` (rwebaudio or none), `ASYNC` (0), `CORE_EXTENSIONS`
(comma list), `CORE_SAVE_EXT` (srm).

## Proof core: the NES `fceumm` fork (`fceumm_local`)

```sh
Tools/emulatorjs/build-fceumm.sh
```

## Serve

```sh
EJS_DATA_DIR=/path/to/emulatorjs/4.2.3/data Tools/emulatorjs/serve.mjs --port 8080 --rom-dir <dir>
# http://127.0.0.1:8080/?core=<name>&rom=/roms/<file>
```

## Headless boot test

```sh
EJS_DATA_DIR=/path/to/emulatorjs/4.2.3/data PLAYWRIGHT_DIR=/path/to/dir-with-node_modules \
  Tools/emulatorjs/boot-test.mjs <name> <rom-file> <out-dir>
```

Writes `screenshot.png` and `console.log` to `<out-dir>`.
Exits non-zero if the game-start event does not fire or the screenshot is blank.
`EXPECT_AUDIO=1` also checks the audio path.

Audio driver and its limits: see [AUDIO.md](AUDIO.md).
