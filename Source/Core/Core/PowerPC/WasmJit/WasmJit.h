// SPDX-License-Identifier: GPL-2.0-or-later

#pragma once

#include <memory>

class JitBase;

namespace Core
{
class System;
}

// PowerPC -> WebAssembly translator core (Emscripten only). Ported from gamecube-webgpu
// src/WasmJit.cpp, commit 833644c0581bdfa31dde738074c3b977d511468f.
std::unique_ptr<JitBase> MakeWasmJit(Core::System& system);
