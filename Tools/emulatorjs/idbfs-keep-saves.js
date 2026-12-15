// Core --pre-js: keeps autoPersist mounts of Emscripten's IndexedDB filesystem (IDBFS) from losing
// files on unmount.
// EmulatorJS 4.2.3 unmounts /data/saves on beforeunload while IDBFS still has a persist queued.
// That persist then reconciles against the emptied path and deletes every stored save.
// The file is lost when the delete commits first.
// Unmounting writes the mount's files to IndexedDB from a snapshot taken first.
// Later persists for that mount do nothing.
Module['preRun'] = [].concat(Module['preRun'] || [], () => {
  const unmountedMounts = new WeakSet();
  const syncfs = IDBFS.syncfs;
  IDBFS.syncfs = (mount, populate, callback) => {
    if (unmountedMounts.has(mount)) return callback(null);
    return syncfs(mount, populate, callback);
  };

  // Puts each snapshot entry into IndexedDB; never deletes, and a failed put is logged.
  const storeSnapshot = (mount, entries) => {
    IDBFS.getDB(mount.mountpoint, (dbError, db) => {
      if (dbError) return console.error('idbfs-keep-saves: open failed', dbError);
      const store = db.transaction([IDBFS.DB_STORE_NAME], 'readwrite').objectStore(IDBFS.DB_STORE_NAME);
      for (const [path, entry] of Object.entries(entries)) {
        IDBFS.storeRemoteEntry(store, path, entry, (error) => {
          if (error) console.error('idbfs-keep-saves: store failed', path, error);
        });
      }
    });
  };

  const snapshotMount = (mount) => {
    const entries = {};
    IDBFS.getLocalSet(mount, (listError, local) => {
      if (listError) return console.error('idbfs-keep-saves: list failed', listError);
      for (const path of Object.keys(local.entries)) {
        IDBFS.loadLocalEntry(path, (loadError, entry) => {
          if (loadError) return console.error('idbfs-keep-saves: load failed', path, loadError);
          entries[path] = entry;
        });
      }
    });
    return entries;
  };

  const unmount = FS.unmount;
  FS.unmount = (mountpoint) => {
    const mounted = FS.lookupPath(mountpoint, { follow_mount: false }).node.mounted;
    if (!mounted || mounted.type !== IDBFS || !mounted.opts?.autoPersist) return unmount(mountpoint);
    const entries = snapshotMount(mounted);
    unmountedMounts.add(mounted);
    unmount(mountpoint);
    storeSnapshot(mounted, entries);
  };
});
