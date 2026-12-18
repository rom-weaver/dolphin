// Copyright 2026 Dolphin Emulator Project
// SPDX-License-Identifier: GPL-2.0-or-later

#include <cmath>
#include <ctime>

#include <emscripten/emscripten.h>

extern "C" int __clock_gettime(clockid_t clock, timespec* ts);

// Emscripten's clock_gettime allocates a BigInt per call in its WebAssembly System Interface
// (WASI) import. Dolphin reads the monotonic clock hundreds of thousands of times a second.
// Safari collects those BigInts too slowly, so read the clock here.
extern "C" int clock_gettime(clockid_t clock, timespec* ts)
{
  if (clock != CLOCK_MONOTONIC)
    return __clock_gettime(clock, ts);

  // Same source and rounding as clock_time_get in Emscripten's library_wasi.js:
  // https://github.com/emscripten-core/emscripten/blob/3.1.74/src/library_wasi.js
  constexpr long long NANOSECONDS_PER_SECOND = 1'000'000'000;
  const long long nanoseconds = std::llround(emscripten_get_now() * 1'000'000.0);
  ts->tv_sec = static_cast<time_t>(nanoseconds / NANOSECONDS_PER_SECOND);
  ts->tv_nsec = static_cast<long>(nanoseconds % NANOSECONDS_PER_SECOND);
  return 0;
}
