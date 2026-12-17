#pragma once

#include <libretro.h>
#include "Common/GL/GLContext.h"

/* retroGL interface*/
class GLContextLR : public GLContext
{
public:
  GLContextLR();
  ~GLContextLR() override;

  bool IsHeadless() const override { return false; }
  void Swap() override;
#ifdef __EMSCRIPTEN__
  // Frames Swap() handed to the frontend since the speed readout last reset these: new pictures,
  // and repeats of the previous one.
  static inline u32 s_new_frames = 0;
  static inline u32 s_repeated_frames = 0;
#endif
  void* GetFuncAddress(const std::string& name) override;
  bool Initialize(const WindowSystemInfo& wsi, bool stereo, bool core) override;
  bool IsInitialized() const { return m_initialized; }
  void Shutdown();

  // libretro has no API for additional contexts, so this creates one directly through
  // EGL/GLX, sharing with whatever frontend context is current on the calling thread.
  std::unique_ptr<GLContext> CreateSharedContext() override;

  // The frontend redraws the last frame between retro_run calls, and Dolphin's GL state blackens
  // that draw. ToFrontend() applies the state seen at the last Swap; FromFrontend() restores
  // Dolphin's.
  static void ToFrontend();
  static void FromFrontend();

private:
  bool m_initialized = false;
};
