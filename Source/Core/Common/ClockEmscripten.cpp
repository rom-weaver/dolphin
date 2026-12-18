// Copyright 2026 Dolphin Emulator Project
// SPDX-License-Identifier: GPL-2.0-or-later

// Emscripten's clock_gettime calls the WASI clock_time_get import, whose 64-bit result makes the
// browser allocate a BigInt on every call. Dolphin reads the monotonic clock hundreds of thousands
// of times a second, and Safari collects that garbage too slowly, so read the same clock here.

#include <cmath>
#include <ctime>

#include <emscripten/emscripten.h>

extern "C" int __clock_gettime(clockid_t clock, timespec* ts);

extern "C" int clock_gettime(clockid_t clock, timespec* ts)
{
  if (clock != CLOCK_MONOTONIC)
    return __clock_gettime(clock, ts);

  // Same source and rounding as Emscripten's clock_time_get for the monotonic clock.
  constexpr long long NANOSECONDS_PER_SECOND = 1'000'000'000;
  const long long nanoseconds = std::llround(emscripten_get_now() * 1'000'000.0);
  ts->tv_sec = static_cast<time_t>(nanoseconds / NANOSECONDS_PER_SECOND);
  ts->tv_nsec = static_cast<long>(nanoseconds % NANOSECONDS_PER_SECOND);
  return 0;
}
