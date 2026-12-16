// Core --pre-js for a build with PROXY_TO_PTHREAD=1 (see build-dolphin.sh).
// RetroArch and the core run on a worker thread there, with the canvas as an OffscreenCanvas.
// EmulatorJS still calls the exports below from the page thread. The frontend patch adds an
// ejs_proxy_<name> wrapper for each one that runs it on the RetroArch thread between frames.
// cwrap looks exports up on Module, so point those names at the wrappers.
// Chrome makes a worker's WebGL context with a round trip to the page thread, so the RetroArch
// thread has to make it while the page thread is free. EmulatorJS calls exports right after
// callMain, and those wait for the RetroArch thread. So start that thread here, after the runtime
// is up and before EmulatorJS downloads the game; it makes the context, then waits for callMain.
Module["postRun"] = [].concat(Module["postRun"] || [], () => {
  if (typeof Module["_ejs_start_program_thread"] === "function") Module["_ejs_start_program_thread"]();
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
