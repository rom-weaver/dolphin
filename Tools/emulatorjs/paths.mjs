#!/usr/bin/env node
// Single source of the DEPS_DIR / OUT_DIR defaults (outside the repository).
// usage: paths.mjs deps|out   prints the directory; DEPS_DIR / OUT_DIR env overrides win.
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const cacheRoot = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'dolphin-emulatorjs');

export const depsDir = resolve(process.env.DEPS_DIR || join(cacheRoot, 'deps'));
export const outDir = resolve(process.env.OUT_DIR || join(cacheRoot, 'out'));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const which = process.argv[2];
  if (which !== 'deps' && which !== 'out') {
    console.error('usage: paths.mjs deps|out');
    process.exit(2);
  }
  console.log(which === 'deps' ? depsDir : outDir);
}
