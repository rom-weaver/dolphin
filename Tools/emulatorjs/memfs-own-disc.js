// Core --pre-js. EmulatorJS writes the whole disc with FS.writeFile(path, data) and no canOwn.
// MEMFS then copies it with .slice(). For a large Uint8Array, let MEMFS keep the array instead.
// EmulatorJS does not touch the array after the write.
Module["preRun"] = [].concat(Module["preRun"] || [], () => {
  const OWN_MIN_BYTES = 16 * 1024 * 1024;
  const writeFile = FS.writeFile;
  FS.writeFile = function (path, data, opts) {
    if (data instanceof Uint8Array && data.byteLength >= OWN_MIN_BYTES) opts = { canOwn: true, ...opts };
    return writeFile.call(this, path, data, opts);
  };
});
