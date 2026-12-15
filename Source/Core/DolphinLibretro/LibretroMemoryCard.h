// SPDX-License-Identifier: GPL-2.0-or-later

#pragma once

#include <cstddef>

#include "Common/CommonTypes.h"
#include "Core/HW/GCMemcard/GCMemcardBase.h"

// Memory card A backed by a static buffer that the frontend reads and writes as
// RETRO_MEMORY_SAVE_RAM. The frontend loads its .srm into the buffer before the EXI device is
// created; the card is formatted in place only when the buffer holds no card (all 0x00 or all 0xFF).
class LibretroMemoryCard : public MemoryCardBase
{
public:
  LibretroMemoryCard(ExpansionInterface::Slot card_slot, bool shift_jis);

  s32 Read(u32 src_address, s32 length, u8* dest_address) override;
  s32 Write(u32 dest_address, s32 length, const u8* src_address) override;
  void ClearBlock(u32 address) override;
  void ClearAll() override;
  void DoState(PointerWrap& p) override;

  static u8* GetSaveRam();
  static size_t GetSaveRamSize();
};
