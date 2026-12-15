// SPDX-License-Identifier: GPL-2.0-or-later
// Force-included into every C++ file when building for Emscripten (see top-level CMakeLists.txt).
// Adapted from gamecube-webgpu src/compat.h:
// https://github.com/alishobeiri/gamecube-webgpu/blob/833644c0581bdfa31dde738074c3b977d511468f/src/compat.h
// The file holds only the arm_neon workaround. Other Emscripten differences are handled at their
// sources: Socket.h, Timer.cpp, Externals/SFML.
#pragma once
#ifdef __EMSCRIPTEN__
// xxhash.h includes <arm_neon.h> inside its extern "C" block when built with -msimd128.
// That header is a SIMD Everywhere (SIMDe) shim that pulls in libc++ and emscripten.h.
// Templates cannot have C linkage. This read MUST come first at file scope, so the include
// guard skips it there.
#if defined(__cplusplus) && defined(__wasm_simd128__)
#include <arm_neon.h>
#endif
#endif
