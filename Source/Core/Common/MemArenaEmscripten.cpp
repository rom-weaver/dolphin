// Copyright 2026 Dolphin Emulator Project
// SPDX-License-Identifier: GPL-2.0-or-later

// WebAssembly cannot map one shared backing at several addresses (no shm_open or mmap).
// It also has no guard-page faults, so fastmem is impossible. The arena is one heap block.
// Its "views" are plain sub-ranges of it. ReserveMemoryRegion fails, which keeps fastmem disabled.

#ifdef __EMSCRIPTEN__

#include "Common/MemArena.h"

#include <cstdlib>
#include <cstring>

#include "Common/CommonTypes.h"
#include "Common/Logging/Log.h"

namespace Common
{
MemArena::MemArena() = default;
MemArena::~MemArena() = default;

void MemArena::GrabSHMSegment(size_t size, std::string_view)
{
  void* memory = nullptr;
  if (posix_memalign(&memory, 0x10000, size) != 0)
  {
    ERROR_LOG_FMT(MEMMAP, "Failed to allocate {} bytes of emulated memory", size);
    return;
  }
  std::memset(memory, 0, size);
  m_backing = static_cast<u8*>(memory);
  m_backing_size = size;
}

void MemArena::ReleaseSHMSegment()
{
  std::free(m_backing);
  m_backing = nullptr;
  m_backing_size = 0;
}

void* MemArena::CreateView(s64 offset, size_t size)
{
  if (!m_backing || offset < 0 || static_cast<u64>(offset) > m_backing_size ||
      size > m_backing_size - static_cast<size_t>(offset))
    return nullptr;
  return m_backing + offset;
}

void MemArena::ReleaseView(void*, size_t)
{
}

u8* MemArena::ReserveMemoryRegion(size_t)
{
  return nullptr;
}

void MemArena::ReleaseMemoryRegion()
{
}

void* MemArena::MapInMemoryRegion(s64, size_t, void*, bool)
{
  return nullptr;
}

bool MemArena::ChangeMappingProtection(void*, size_t, bool)
{
  return false;
}

void MemArena::UnmapFromMemoryRegion(void*, size_t)
{
}

size_t MemArena::GetPageSize() const
{
  return 0x10000;
}

LazyMemoryRegion::LazyMemoryRegion() = default;

LazyMemoryRegion::~LazyMemoryRegion()
{
  Release();
}

void* LazyMemoryRegion::Create(size_t size)
{
  if (size == 0 || m_memory)
    return nullptr;
  void* memory = std::calloc(1, size);
  if (!memory)
    return nullptr;
  m_memory = memory;
  m_size = size;
  return memory;
}

void LazyMemoryRegion::Clear()
{
  if (m_memory)
    std::memset(m_memory, 0, m_size);
}

void LazyMemoryRegion::Release()
{
  std::free(m_memory);
  m_memory = nullptr;
  m_size = 0;
}
}  // namespace Common

#endif
