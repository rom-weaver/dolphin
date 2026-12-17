#include "GLContextLR.h"
#include "Common/Logging/Log.h"
#include "Core/Config/MainSettings.h"
#include "VideoCommon/VideoCommon.h"
#include "VideoCommon/Present.h"
#include "DolphinLibretro/Common/Options.h"
#include "DolphinLibretro/VideoContexts/ContextStatus.h"
#include "DolphinLibretro/Video.h"
#ifdef __EMSCRIPTEN__
#include "VideoBackends/OGL/SamplerCache.h"
#include "VideoBackends/OGL/OGLGfx.h"
#include "VideoBackends/OGL/ProgramShaderCache.h"
#endif

#include <cstring>
#include <memory>
#include <vector>

#include "Common/GL/GLExtensions/GLExtensions.h"

#if defined(HAVE_EGL)
#include <EGL/egl.h>
#include <EGL/eglext.h>
#endif

#if defined(HAVE_X11)
#include "Common/DynamicLibrary.h"
#endif

namespace
{
// Version/profile of the frontend context, so worker contexts are created to match it.
struct CurrentGLVersion
{
  GLint major = 0;
  GLint minor = 0;
  bool core_profile = false;
};

CurrentGLVersion QueryCurrentGLVersion(bool gles)
{
  CurrentGLVersion v;
  glGetIntegerv(GL_MAJOR_VERSION, &v.major);
  glGetIntegerv(GL_MINOR_VERSION, &v.minor);
  if (!gles && (v.major > 3 || (v.major == 3 && v.minor >= 2)))
  {
    GLint mask = 0;
    glGetIntegerv(GL_CONTEXT_PROFILE_MASK, &mask);
    v.core_profile = (mask & GL_CONTEXT_CORE_PROFILE_BIT) != 0;
  }
  return v;
}

#ifdef __EMSCRIPTEN__
struct GLHandoffState
{
  bool valid = false;
  GLboolean scissor_test = GL_FALSE;
  GLboolean color_mask[4] = {GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE};
  GLint vertex_array = 0;
};

// Texture units the frontend may draw with: its frame, fonts and shader passes.
constexpr u32 FRONTEND_TEXTURE_UNITS = 8;

GLHandoffState s_frontend_state;
GLHandoffState s_dolphin_state;

// Reads Dolphin's own record of the state, not the GL context. A WebGL state query waits for the
// browser's GPU process to finish every queued draw, which stalled the frame twice per retro_run.
// Dolphin keeps the scissor test on between draws, so the caller passes it.
void CaptureGLHandoffState(GLHandoffState* state, bool scissor_test)
{
  state->scissor_test = scissor_test;
  OGL::GetOGLGfx()->GetColorMask(state->color_mask);
  state->vertex_array = static_cast<GLint>(OGL::ProgramShaderCache::GetLastVertexArray());
  // The cache forgets the binding when a vertex format is deleted; only then ask the context.
  if (state->vertex_array == 0)
    glGetIntegerv(GL_VERTEX_ARRAY_BINDING, &state->vertex_array);
  state->valid = true;
}

void ApplyGLHandoffState(const GLHandoffState& state)
{
  if (state.scissor_test)
    glEnable(GL_SCISSOR_TEST);
  else
    glDisable(GL_SCISSOR_TEST);
  glColorMask(state.color_mask[0], state.color_mask[1], state.color_mask[2], state.color_mask[3]);
  glBindVertexArray(static_cast<GLuint>(state.vertex_array));
}
#endif

#if defined(HAVE_EGL)
class GLContextLRSharedEGL final : public GLContext
{
public:
  GLContextLRSharedEGL(Mode mode, EGLDisplay display, EGLContext context, EGLSurface surface)
      : m_display(display), m_context(context), m_surface(surface)
  {
    m_opengl_mode = mode;
    m_is_shared = true;
  }

  ~GLContextLRSharedEGL() override
  {
    if (eglGetCurrentContext() == m_context)
      ClearCurrent();
    if (m_surface != EGL_NO_SURFACE)
      eglDestroySurface(m_display, m_surface);
    eglDestroyContext(m_display, m_context);
  }

  bool IsHeadless() const override { return true; }

  bool MakeCurrent() override
  {
    eglBindAPI(m_opengl_mode == Mode::OpenGLES ? EGL_OPENGL_ES_API : EGL_OPENGL_API);
    return eglMakeCurrent(m_display, m_surface, m_surface, m_context) == EGL_TRUE;
  }

  bool ClearCurrent() override
  {
    return eglMakeCurrent(m_display, EGL_NO_SURFACE, EGL_NO_SURFACE, EGL_NO_CONTEXT) == EGL_TRUE;
  }

  void* GetFuncAddress(const std::string& name) override
  {
    return reinterpret_cast<void*>(Libretro::Video::hw_render.get_proc_address(name.c_str()));
  }

private:
  EGLDisplay m_display;
  EGLContext m_context;
  EGLSurface m_surface;
};

std::unique_ptr<GLContext> CreateSharedEGL(GLContext::Mode mode)
{
  const bool gles = mode == GLContext::Mode::OpenGLES;
  eglBindAPI(gles ? EGL_OPENGL_ES_API : EGL_OPENGL_API);

  const EGLContext share = eglGetCurrentContext();
  const EGLDisplay display = eglGetCurrentDisplay();
  if (share == EGL_NO_CONTEXT || display == EGL_NO_DISPLAY)
    return nullptr;

  EGLint config_id = 0;
  eglQueryContext(display, share, EGL_CONFIG_ID, &config_id);
  const EGLint config_attribs[] = {EGL_CONFIG_ID, config_id, EGL_NONE};
  EGLConfig config = nullptr;
  EGLint num_configs = 0;
  if (!eglChooseConfig(display, config_attribs, &config, 1, &num_configs) || num_configs < 1)
    config = nullptr;  // EGL_NO_CONFIG_KHR, frontend may have used EGL_KHR_no_config_context

  const CurrentGLVersion ver = QueryCurrentGLVersion(gles);
  std::vector<EGLint> ctx_attribs = {EGL_CONTEXT_MAJOR_VERSION_KHR, ver.major,
                                     EGL_CONTEXT_MINOR_VERSION_KHR, ver.minor};
  if (!gles)
  {
    ctx_attribs.push_back(EGL_CONTEXT_OPENGL_PROFILE_MASK_KHR);
    ctx_attribs.push_back(ver.core_profile ? EGL_CONTEXT_OPENGL_CORE_PROFILE_BIT_KHR :
                                             EGL_CONTEXT_OPENGL_COMPATIBILITY_PROFILE_BIT_KHR);
  }
  ctx_attribs.push_back(EGL_NONE);

  EGLContext context = eglCreateContext(display, config, share, ctx_attribs.data());
  if (context == EGL_NO_CONTEXT)
  {
    // No EGL_KHR_create_context, fall back to the basic attributes.
    const EGLint es_attribs[] = {EGL_CONTEXT_CLIENT_VERSION, 3, EGL_NONE};
    const EGLint gl_attribs[] = {EGL_NONE};
    context = eglCreateContext(display, config, share, gles ? es_attribs : gl_attribs);
  }
  if (context == EGL_NO_CONTEXT)
  {
    WARN_LOG_FMT(VIDEO, "Shared context: eglCreateContext failed {:#06x}", eglGetError());
    return nullptr;
  }

  // Worker contexts never draw, so avoid a surface when possible.
  EGLSurface surface = EGL_NO_SURFACE;
  const char* exts = eglQueryString(display, EGL_EXTENSIONS);
  if (!exts || !strstr(exts, "EGL_KHR_surfaceless_context"))
  {
    const EGLint pbuffer_attribs[] = {EGL_WIDTH, 1, EGL_HEIGHT, 1, EGL_NONE};
    surface = config ? eglCreatePbufferSurface(display, config, pbuffer_attribs) : EGL_NO_SURFACE;
    if (surface == EGL_NO_SURFACE)
    {
      WARN_LOG_FMT(VIDEO, "Shared context: no surfaceless support and pbuffer creation failed");
      eglDestroyContext(display, context);
      return nullptr;
    }
  }

  INFO_LOG_FMT(VIDEO, "Created EGL shared context for shader compiling");
  return std::make_unique<GLContextLRSharedEGL>(mode, display, context, surface);
}
#endif  // HAVE_EGL

#if defined(HAVE_X11)
// GLX is loaded at runtime (rather than including GL/glx.h, which conflicts with Dolphin's GL
// loader, and linking libGL), using whichever libGL the frontend already has loaded.
namespace GLX
{
using Display = void;
using GLXContext = void*;
using GLXFBConfig = void*;
using GLXDrawable = unsigned long;
using XErrorHandler = int (*)(Display*, void*);

constexpr int GLX_SCREEN = 0x800C;
constexpr int GLX_FBCONFIG_ID = 0x8013;
constexpr int GLX_CONTEXT_MAJOR_VERSION_ARB = 0x2091;
constexpr int GLX_CONTEXT_MINOR_VERSION_ARB = 0x2092;
constexpr int GLX_CONTEXT_PROFILE_MASK_ARB = 0x9126;
constexpr int GLX_CONTEXT_CORE_PROFILE_BIT_ARB = 0x1;
constexpr int GLX_CONTEXT_COMPATIBILITY_PROFILE_BIT_ARB = 0x2;
constexpr int GLX_CONTEXT_ES2_PROFILE_BIT_EXT = 0x4;

GLXContext (*GetCurrentContext)();
Display* (*GetCurrentDisplay)();
int (*QueryContext)(Display*, GLXContext, int, int*);
GLXFBConfig* (*ChooseFBConfig)(Display*, int, const int*, int*);
void* (*GetProcAddressARB)(const unsigned char*);
int (*MakeContextCurrent)(Display*, GLXDrawable, GLXDrawable, GLXContext);
void (*DestroyContext)(Display*, GLXContext);
GLXContext (*CreateContextAttribsARB)(Display*, GLXFBConfig, GLXContext, int, const int*);
int (*XFree)(void*);
int (*XSync)(Display*, int);
XErrorHandler (*XSetErrorHandler)(XErrorHandler);

bool Load()
{
  static Common::DynamicLibrary libgl;
  static Common::DynamicLibrary libx11;
  static const bool loaded = [] {
    if (!libgl.Open("libGL.so.1") && !libgl.Open("libGL.so"))
      return false;
    if (!libx11.Open("libX11.so.6") && !libx11.Open("libX11.so"))
      return false;
    return libgl.GetSymbol("glXGetCurrentContext", &GetCurrentContext) &&
           libgl.GetSymbol("glXGetCurrentDisplay", &GetCurrentDisplay) &&
           libgl.GetSymbol("glXQueryContext", &QueryContext) &&
           libgl.GetSymbol("glXChooseFBConfig", &ChooseFBConfig) &&
           libgl.GetSymbol("glXGetProcAddressARB", &GetProcAddressARB) &&
           libgl.GetSymbol("glXMakeContextCurrent", &MakeContextCurrent) &&
           libgl.GetSymbol("glXDestroyContext", &DestroyContext) &&
           libx11.GetSymbol("XFree", &XFree) && libx11.GetSymbol("XSync", &XSync) &&
           libx11.GetSymbol("XSetErrorHandler", &XSetErrorHandler) &&
           (CreateContextAttribsARB = reinterpret_cast<decltype(CreateContextAttribsARB)>(
                GetProcAddressARB(reinterpret_cast<const unsigned char*>(
                    "glXCreateContextAttribsARB")))) != nullptr;
  }();
  return loaded;
}

int IgnoreXError(Display*, void*)
{
  return 0;
}
}  // namespace GLX

class GLContextLRSharedGLX final : public GLContext
{
public:
  GLContextLRSharedGLX(Mode mode, GLX::Display* display, GLX::GLXContext context)
      : m_display(display), m_context(context)
  {
    m_opengl_mode = mode;
    m_is_shared = true;
  }

  ~GLContextLRSharedGLX() override
  {
    if (GLX::GetCurrentContext() == m_context)
      ClearCurrent();
    GLX::DestroyContext(m_display, m_context);
  }

  bool IsHeadless() const override { return true; }

  // GLX_ARB_create_context allows GL 3.0+ contexts to be made current without a drawable.
  bool MakeCurrent() override { return GLX::MakeContextCurrent(m_display, 0, 0, m_context) != 0; }
  bool ClearCurrent() override { return GLX::MakeContextCurrent(m_display, 0, 0, nullptr) != 0; }

  void* GetFuncAddress(const std::string& name) override
  {
    return reinterpret_cast<void*>(Libretro::Video::hw_render.get_proc_address(name.c_str()));
  }

private:
  GLX::Display* m_display;
  GLX::GLXContext m_context;
};

std::unique_ptr<GLContext> CreateSharedGLX(GLContext::Mode mode)
{
  if (!GLX::Load())
    return nullptr;

  GLX::GLXContext share = GLX::GetCurrentContext();
  GLX::Display* display = GLX::GetCurrentDisplay();
  if (!share || !display)
    return nullptr;

  int screen = 0;
  int fbconfig_id = 0;
  GLX::QueryContext(display, share, GLX::GLX_SCREEN, &screen);
  GLX::QueryContext(display, share, GLX::GLX_FBCONFIG_ID, &fbconfig_id);
  const int fb_attribs[] = {GLX::GLX_FBCONFIG_ID, fbconfig_id, 0};
  int num_configs = 0;
  GLX::GLXFBConfig* configs = GLX::ChooseFBConfig(display, screen, fb_attribs, &num_configs);
  if (!configs || num_configs < 1)
  {
    WARN_LOG_FMT(VIDEO, "Shared context: no GLXFBConfig matching frontend context");
    return nullptr;
  }
  GLX::GLXFBConfig config = configs[0];
  GLX::XFree(configs);

  const bool gles = mode == GLContext::Mode::OpenGLES;
  const CurrentGLVersion ver = QueryCurrentGLVersion(gles);
  const int profile = gles ? GLX::GLX_CONTEXT_ES2_PROFILE_BIT_EXT :
                      ver.core_profile ? GLX::GLX_CONTEXT_CORE_PROFILE_BIT_ARB :
                                         GLX::GLX_CONTEXT_COMPATIBILITY_PROFILE_BIT_ARB;
  const int ctx_attribs[] = {GLX::GLX_CONTEXT_MAJOR_VERSION_ARB, ver.major,
                             GLX::GLX_CONTEXT_MINOR_VERSION_ARB, ver.minor,
                             GLX::GLX_CONTEXT_PROFILE_MASK_ARB,  profile,
                             0};

  // A failed glXCreateContextAttribsARB raises an X error, and the default handler would
  // terminate the frontend, so swallow errors while creating.
  GLX::XSync(display, 0);
  const GLX::XErrorHandler old_handler = GLX::XSetErrorHandler(GLX::IgnoreXError);
  GLX::GLXContext context = GLX::CreateContextAttribsARB(display, config, share, 1, ctx_attribs);
  GLX::XSync(display, 0);
  GLX::XSetErrorHandler(old_handler);

  if (!context)
  {
    WARN_LOG_FMT(VIDEO, "Shared context: glXCreateContextAttribsARB failed");
    return nullptr;
  }

  INFO_LOG_FMT(VIDEO, "Created GLX shared context for shader compiling");
  return std::make_unique<GLContextLRSharedGLX>(mode, display, context);
}
#endif  // HAVE_X11
}  // namespace

GLContextLR::GLContextLR()
{
}

GLContextLR::~GLContextLR() = default;

void* GLContextLR::GetFuncAddress(const std::string& name)
{
  return (void*)Libretro::Video::hw_render.get_proc_address(name.c_str());
}

bool GLContextLR::Initialize(const WindowSystemInfo& wsi, bool stereo, bool core)
{
  const int efbScale = Libretro::Options::GetCached<int>(Libretro::Options::gfx_settings::EFB_SCALE, 1);
  m_backbuffer_width = Libretro::Video::GetAdjustedBaseWidth() * efbScale;
  m_backbuffer_height = Libretro::Video::GetAdjustedBaseHeight() * efbScale;

  switch (Libretro::Video::hw_render.context_type)
  {
    case RETRO_HW_CONTEXT_OPENGLES_VERSION:
    case RETRO_HW_CONTEXT_OPENGLES3:
      m_opengl_mode = Mode::OpenGLES;
      break;
    case RETRO_HW_CONTEXT_OPENGL_CORE:
    case RETRO_HW_CONTEXT_OPENGL:
    default:
      m_opengl_mode = Mode::OpenGL;
      break;
  }

  if (!g_context_status.IsReady())
  {
    m_initialized = false;
    return false;
  }

  m_initialized = true;

  return true;
}

void GLContextLR::Swap()
{
  // Nothing to hand over when the video callback is unset on a first blank frame. This happens,
  // for example, when RetroArch resets the context for content whose load then fails.
  if (!Libretro::Video::video_cb)
    return;

#ifdef __EMSCRIPTEN__
  // Dolphin leaves GL_SCISSOR_TEST on with the scissor box set to the emulated framebuffer size.
  // RetroArch does not reset it. The scaled canvas draw would clip to that box, showing a zoomed
  // corner.
  glDisable(GL_SCISSOR_TEST);
  // A sampler object overrides the filtering of whatever texture the frontend binds to that unit.
  // RetroArch's font texture has no mipmaps, so under one of Dolphin's mipmapped samplers its text
  // (the FPS display, messages) drew as black boxes. The frontend's own binds replace Dolphin's
  // textures, so Dolphin must bind those again too.
  for (u32 unit = 0; unit < FRONTEND_TEXTURE_UNITS; unit++)
  {
    glBindSampler(unit, 0);
    OGL::g_sampler_cache->InvalidateBinding(unit);
    OGL::GetOGLGfx()->InvalidateTextureBinding(unit);
  }
  // RetroArch binds the frame's texture to whichever unit is active and then samples unit 0. With
  // another unit left active, it drew the frame from an empty unit 0: a black picture.
  glActiveTexture(GL_TEXTURE0);
  CaptureGLHandoffState(&s_frontend_state, false);
  (VideoCommon::g_is_duplicate_frame ? s_repeated_frames : s_new_frames)++;
#endif
  Libretro::Video::video_cb(VideoCommon::g_is_duplicate_frame ? nullptr : RETRO_HW_FRAME_BUFFER_VALID,
        m_backbuffer_width, m_backbuffer_height, 0);
#ifdef __EMSCRIPTEN__
  glEnable(GL_SCISSOR_TEST);
#endif
}

void GLContextLR::ToFrontend()
{
#ifdef __EMSCRIPTEN__
  if (!s_frontend_state.valid || !g_gfx)
    return;
  CaptureGLHandoffState(&s_dolphin_state, true);
  ApplyGLHandoffState(s_frontend_state);
#endif
}

void GLContextLR::FromFrontend()
{
#ifdef __EMSCRIPTEN__
  if (s_dolphin_state.valid)
    ApplyGLHandoffState(s_dolphin_state);
  s_dolphin_state.valid = false;
#endif
}

std::unique_ptr<GLContext> GLContextLR::CreateSharedContext()
{
  // Must be called on the thread the frontend's context is current on.
#if defined(HAVE_EGL)
  if (auto context = CreateSharedEGL(m_opengl_mode))
    return context;
#endif
#if defined(HAVE_X11)
  if (auto context = CreateSharedGLX(m_opengl_mode))
    return context;
#endif
  return nullptr;
}

void GLContextLR::Shutdown()
{
  m_initialized = false;
}
