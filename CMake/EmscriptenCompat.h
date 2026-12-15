// SPDX-License-Identifier: GPL-2.0-or-later
// Force-included into every C++ file when building for Emscripten (see top-level CMakeLists.txt).
// Adapted from gamecube-webgpu src/compat.h. Only holds the arm_neon workaround; the other
// Emscripten differences are handled at their sources (Socket.h, Timer.cpp, Externals/SFML).
#pragma once
#ifdef __EMSCRIPTEN__
// xxhash.h includes <arm_neon.h> (a SIMDe shim that pulls libc++ and emscripten.h) from inside its
// own extern "C" block when built with -msimd128, and templates cannot have C linkage. Read it
// once at file scope first so the include guard skips it there.
#if defined(__cplusplus) && defined(__wasm_simd128__)
#include <arm_neon.h>
#endif
#endif
