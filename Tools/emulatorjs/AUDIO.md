# Audio in packaged cores

Packaged cores use the RetroArch web audio driver, `rwebaudio` (`AUDIO=rwebaudio`, default).
`AUDIO=none` builds without audio. Commands: see [README.md](README.md).

## Why not OpenAL

EmulatorJS 4.2.3 cores play audio through OpenAL. In the pinned RetroArch, OpenAL forces
asyncify (`ASYNC=1`). These cores build without asyncify, so they use `rwebaudio` instead.

`build-core.sh` applies `patches/retroarch-rwebaudio-emulatorjs.patch` to the RetroArch build tree.
The patch compiles `rwebaudio.c` under `EMULATORJS=1` and adds `platform_emscripten_get_browser`.

## Volume, mute and capture

`patches/retroarch-rwebaudio-emulatorjs.patch` also changes `emscripten/library_rwebaudio.js`.
`RWebAudioInit` creates a `GainNode` and sets `Module.AL = { currentCtx: { audioCtx, sources: [{ gain }] } }`,
the OpenAL shape EmulatorJS drives. It starts the gain at EmulatorJS's volume, or at 0 when EmulatorJS starts
muted (EmulatorJS applies its volume before the core exists). Buffer sources connect to that gain, and
`RWebAudioFree` deletes `Module.AL`. `EXPECT_VOLUME=1` in the boot test proves it: EmulatorJS's volume and mute change the gain it finds through
its own `Module.AL`, the core's buffer sources connect to that gain, and the gain connects to the output.

## Limits

EmulatorJS's click-to-resume check (`checkStarted`, Safari mobile only) reads the context state through the same
`Module.AL`; resuming on a tap is untested.
Upstream RetroArch's `Makefile.emulatorjs` warns that `rwebaudio` can freeze pages.
It also warns that `rwebaudio` is weak on Firefox and iOS.
