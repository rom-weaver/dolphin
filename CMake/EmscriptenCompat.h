// SPDX-License-Identifier: GPL-2.0-or-later
// Force-included into every C++ file when building for Emscripten (see top-level CMakeLists.txt).
// Adapted from gamecube-webgpu src/compat.h. Keeps the vendored sources unpatched.
#pragma once
#ifdef __EMSCRIPTEN__
// xxhash.h includes <arm_neon.h> (a SIMDe shim that pulls libc++ and emscripten.h) from inside its
// own extern "C" block when built with -msimd128, and templates cannot have C linkage. Read it
// once at file scope first so the include guard skips it there.
#if defined(__cplusplus) && defined(__wasm_simd128__)
#include <arm_neon.h>
#endif
// SFML refuses to compile on a UNIX it does not know. Emscripten's sockets are POSIX/Linux-like,
// so let its Config.hpp pick the Linux branch (only while that one header is read).
#if !defined(__linux__) && defined(__cplusplus) && __cplusplus >= 201703L
#define __linux__ 1
#include <SFML/Config.hpp>
#undef __linux__
#endif
// Common/Timer.cpp: non-Linux UNIX path wants BSD's CLOCK_UPTIME.
#include <time.h>
#ifndef CLOCK_UPTIME
#define CLOCK_UPTIME CLOCK_MONOTONIC
#endif
// Core/IOS/Network/Socket.h: its generic-UNIX branch forgets these.
#include <arpa/inet.h>
#include <net/if.h>
#include <netdb.h>
#include <poll.h>
#include <sys/ioctl.h>
#include <sys/socket.h>
typedef struct pollfd pollfd_t;
#endif
