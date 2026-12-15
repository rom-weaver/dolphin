// Core --pre-js: keeps IDBFS autoPersist mounts from deleting their IndexedDB files when unmounted.
// EmulatorJS 4.2.3 unmounts /data/saves on beforeunload while IDBFS still has a persist queued. That
// persist then reconciles against the emptied path and deletes every stored save (the file is lost
// whenever the delete commits before the page dies). Unmounting here writes the mount's current files
// to IndexedDB from a snapshot taken first, and a persist for an unmounted mount does nothing.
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
