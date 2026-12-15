// SPDX-License-Identifier: GPL-2.0-or-later

#include "DolphinLibretro/LibretroMemoryCard.h"

#include <algorithm>
#include <array>
#include <cstring>
#include <mutex>

#include "Common/ChunkFile.h"
#include "Common/Logging/Log.h"
#include "Common/Timer.h"
#include "Core/HW/EXI/EXI_DeviceIPL.h"
#include "Core/HW/GCMemcard/GCMemcard.h"
#include "Core/HW/Sram.h"
#include "Core/System.h"

namespace
{
constexpr u16 CARD_SIZE_MBITS = Memcard::MBIT_SIZE_MEMORY_CARD_251;
constexpr u32 CARD_SIZE_BYTES = CARD_SIZE_MBITS * Memcard::MBIT_TO_BLOCKS * Memcard::BLOCK_SIZE;

std::array<u8, CARD_SIZE_BYTES> s_card_data;

// Serializes card writes against clears, formatting and save states. The frontend reads
// s_card_data through a raw pointer and cannot take it, so a save taken mid-write may hold a
// partial write; the next save is complete.
std::mutex s_card_mutex;

bool IsInBounds(u32 address, s32 length)
{
  return length >= 0 && static_cast<u64>(address) + static_cast<u64>(length) <= CARD_SIZE_BYTES;
}

// The save RAM holds no card before the frontend loads a .srm: all 0x00 or all 0xFF. Any other
// content is a card, even a damaged one, and is kept as-is so no saves on it are erased.
bool HasNoCard()
{
  const auto is_byte = [](u8 byte) { return [byte](u8 value) { return value == byte; }; };
  return std::ranges::all_of(s_card_data, is_byte(0x00)) ||
         std::ranges::all_of(s_card_data, is_byte(0xFF));
}

void FormatCard(bool shift_jis)
{
  const auto& sram = Core::System::GetInstance().GetSRAM();
  const u64 format_time =
      Common::Timer::GetLocalTimeSinceJan1970() - ExpansionInterface::CEXIIPL::GC_EPOCH;

  s_card_data.fill(0xFF);
  Memcard::GCMemcard::Format(s_card_data.data(), sram.settings_ex.flash_id[Memcard::SLOT_A],
                             CARD_SIZE_MBITS, shift_jis, sram.settings.rtc_bias,
                             static_cast<u32>(sram.settings.language), format_time);
}
}  // namespace

LibretroMemoryCard::LibretroMemoryCard(ExpansionInterface::Slot card_slot, bool shift_jis)
    : MemoryCardBase(card_slot, CARD_SIZE_MBITS)
{
  std::lock_guard lock(s_card_mutex);
  if (!HasNoCard())
    return;

  INFO_LOG_FMT(EXPANSIONINTERFACE, "No memory card in save RAM, formatting a new one.");
  FormatCard(shift_jis);
}

s32 LibretroMemoryCard::Read(u32 src_address, s32 length, u8* dest_address)
{
  if (!IsInBounds(src_address, length))
    return -1;

  std::lock_guard lock(s_card_mutex);
  std::memcpy(dest_address, &s_card_data[src_address], length);
  return length;
}

s32 LibretroMemoryCard::Write(u32 dest_address, s32 length, const u8* src_address)
{
  if (!IsInBounds(dest_address, length))
    return -1;

  std::lock_guard lock(s_card_mutex);
  std::memcpy(&s_card_data[dest_address], src_address, length);
  return length;
}

void LibretroMemoryCard::ClearBlock(u32 address)
{
  if ((address & (Memcard::BLOCK_SIZE - 1)) != 0 || !IsInBounds(address, Memcard::BLOCK_SIZE))
    return;

  std::lock_guard lock(s_card_mutex);
  std::memset(&s_card_data[address], 0xFF, Memcard::BLOCK_SIZE);
}

void LibretroMemoryCard::ClearAll()
{
  std::lock_guard lock(s_card_mutex);
  s_card_data.fill(0xFF);
}

void LibretroMemoryCard::DoState(PointerWrap& p)
{
  std::lock_guard lock(s_card_mutex);
  p.DoArray(s_card_data.data(), CARD_SIZE_BYTES);
}

u8* LibretroMemoryCard::GetSaveRam()
{
  return s_card_data.data();
}

size_t LibretroMemoryCard::GetSaveRamSize()
{
  return CARD_SIZE_BYTES;
}
