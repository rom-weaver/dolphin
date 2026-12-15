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
  void* GetFuncAddress(const std::string& name) override;
  bool Initialize(const WindowSystemInfo& wsi, bool stereo, bool core) override;
  bool IsInitialized() const { return m_initialized; }
  void Shutdown();

  // libretro has no API for additional contexts, so this creates one directly through
  // EGL/GLX, sharing with whatever frontend context is current on the calling thread.
  std::unique_ptr<GLContext> CreateSharedContext() override;

  // The frontend redraws the last frame between retro_run calls, for a screenshot or a duplicated
  // frame. Dolphin's GL state at the end of retro_run then differs from its state at Swap: the
  // scissor test is on and the vertex array and color mask are Dolphin's, which blackens
  // RetroArch's draw. ToFrontend() swaps in the state seen at the last Swap and FromFrontend()
  // restores Dolphin's own before it renders again. Both are no-ops without a prior Swap.
  static void ToFrontend();
  static void FromFrontend();

private:
  bool m_initialized = false;
};
