# Audio in packaged cores

Packaged cores use the RetroArch web audio driver, `rwebaudio` (`AUDIO=rwebaudio`, default).
`AUDIO=none` builds without audio. Commands: see [README.md](README.md).

## Why not OpenAL

EmulatorJS 4.2.3 cores play audio through OpenAL. In the pinned RetroArch, OpenAL forces
asyncify (`ASYNC=1`). These cores build without asyncify, so they use `rwebaudio` instead.

`build-core.sh` applies `patches/retroarch-rwebaudio-emulatorjs.patch` to the RetroArch build tree.
The patch compiles `rwebaudio.c` under `EMULATORJS=1` and adds `platform_emscripten_get_browser`.

## Limits

EmulatorJS 4.2.3 drives the volume slider, mute, click-to-resume, and audio capture only through
OpenAL (`Module.AL`). With the `rwebaudio` default, those controls do nothing.
Upstream RetroArch's `Makefile.emulatorjs` warns that `rwebaudio` can freeze pages.
It also warns that `rwebaudio` is weak on Firefox and iOS.
