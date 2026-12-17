// Core --pre-js for a build with PROXY_TO_PTHREAD=1 (see build-dolphin.sh).
// RetroArch and the core run on a worker thread there, with the canvas as an OffscreenCanvas.
// EmulatorJS still calls the exports below from the page thread. The frontend patch adds an
// ejs_proxy_<name> wrapper for each one that runs it on the RetroArch thread between frames.
// cwrap looks exports up on Module, so point those names at the wrappers.
// Chrome makes a worker's WebGL context with a round trip to the page thread, so the RetroArch
// thread has to make it while the page thread is free. EmulatorJS calls exports right after
// callMain, and those wait for the RetroArch thread. So start that thread here, after the runtime
// is up and before EmulatorJS downloads the game; it makes the context, then waits for callMain.
// RetroArch's main loop on its thread runs with setImmediate timing. Workers have no setImmediate,
// and Emscripten's stand-in sends every loop turn to the page thread and back. While the page
// thread waits on an export call, the loop then stops before the frame end that would answer it,
// and the page locks up (EmulatorJS calls getDiskCount right after callMain). A MessageChannel
// inside the worker schedules the next turn without the page thread.
if (typeof setImmediate === "undefined" && typeof WorkerGlobalScope !== "undefined" &&
    typeof MessageChannel === "function" && self instanceof WorkerGlobalScope) {
  const ejsImmediates = [];
  const ejsImmediateChannel = new MessageChannel();
  ejsImmediateChannel.port1.onmessage = () => ejsImmediates.shift()?.();
  globalThis.setImmediate = (func) => {
    ejsImmediates.push(func);
    ejsImmediateChannel.port2.postMessage(0);
  };
}
// A page that already has the game (a local file) can reach callMain before the RetroArch thread has made
// the context. Its export calls then block the page thread while the context waits for it, and the
// page locks up. So EmulatorJS gets the module only once the thread has made the context and
// presented its first frame.
// readyPromiseResolve is Emscripten's: it hands the module to the page's `await`.
let ejsReadyModule = null;
let ejsProgramThreadReady = false;
const ejsResolveReady = typeof readyPromiseResolve === "function" ? readyPromiseResolve : null;
const ejsReleaseModule = () => {
  if (ejsProgramThreadReady || !ejsResolveReady) return;
  ejsProgramThreadReady = true;
  if (ejsReadyModule) ejsResolveReady(ejsReadyModule);
};
Module["ejsProgramThreadReady"] = ejsReleaseModule;
if (ejsResolveReady) {
  readyPromiseResolve = (module) => {
    ejsReadyModule = module;
    if (ejsProgramThreadReady) ejsResolveReady(module);
  };
}
Module["postRun"] = [].concat(Module["postRun"] || [], () => {
  if (typeof Module["_ejs_start_program_thread"] !== "function") return ejsReleaseModule();
  Module["_ejs_start_program_thread"]();
  // The context normally exists within a second. Never hold EmulatorJS back for good.
  setTimeout(() => {
    if (ejsProgramThreadReady) return;
    console.warn("[dolphin] the RetroArch thread has not made its WebGL context after 30 s; starting anyway");
    ejsReleaseModule();
  }, 30000);
});
Module["preRun"] = [].concat(Module["preRun"] || [], () => {
  for (const name of [
    "system_restart", "save_state_info", "load_state", "get_core_options", "ejs_set_variable",
    "set_cheat", "reset_cheat", "shader_enable", "get_disk_count", "get_current_disk",
    "set_current_disk", "save_file_path", "cmd_savefiles", "supports_states",
    "refresh_save_files", "set_vsync", "set_video_rotation", "get_video_dimensions",
    "toggleMainLoop",
  ]) {
    const proxied = Module["_ejs_proxy_" + name];
    if (typeof proxied === "function") Module["_" + name] = proxied;
  }
});
