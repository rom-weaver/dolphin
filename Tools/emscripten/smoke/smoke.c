// SPDX-License-Identifier: GPL-2.0-or-later
// Minimal headless libretro frontend used to smoke-test dolphin_libretro_emscripten.a under Node.
// Usage: node smoke.js <system-dir> <save-dir> <game.dol> [frames] [key=value,key=value core options]
#include <libretro.h>

#include <errno.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static const char* g_system_dir;
static const char* g_save_dir;
static unsigned long g_video_frames, g_dupe_frames, g_audio_frames;
static unsigned g_width, g_height;

static void log_cb(enum retro_log_level level, const char* fmt, ...)
{
  if (level < RETRO_LOG_INFO)
    return;
  va_list ap;
  va_start(ap, fmt);
  fputs("[core] ", stderr);
  vfprintf(stderr, fmt, ap);
  va_end(ap);
}

// WasmJit counters (WasmJit.cpp): 0 JIT instances, 1 modules installed, 2 blocks translated, 3 rejected.
extern unsigned gcw_jit_stat(int which);

static const char* g_core_options;  // "dolphin_cpu_core=5,dolphin_xyz=abc"

// Looks up key in g_core_options. Returns NULL when unset.
static const char* option_override(const char* key)
{
  static char value[64];
  const char* list = g_core_options;
  const size_t key_len = strlen(key);
  while (list && *list)
  {
    const char* end = strchr(list, ',');
    const size_t len = end ? (size_t)(end - list) : strlen(list);
    if (len > key_len + 1 && strncmp(list, key, key_len) == 0 && list[key_len] == '=')
    {
      snprintf(value, sizeof(value), "%.*s", (int)(len - key_len - 1), list + key_len + 1);
      return value;
    }
    list = end ? end + 1 : NULL;
  }
  return NULL;
}

static bool env_cb(unsigned cmd, void* data)
{
  switch (cmd)
  {
  case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
    *(const char**)data = g_system_dir;
    return true;
  case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY:
    *(const char**)data = g_save_dir;
    return true;
  case RETRO_ENVIRONMENT_GET_CORE_ASSETS_DIRECTORY:
    *(const char**)data = g_system_dir;
    return true;
  case RETRO_ENVIRONMENT_GET_LOG_INTERFACE:
    ((struct retro_log_callback*)data)->log = log_cb;
    return true;
  case RETRO_ENVIRONMENT_GET_VARIABLE:
  {
    // Headless: no OpenGL, so ask for the Null video backend (Options.h gfx_settings::RENDERER).
    struct retro_variable* var = (struct retro_variable*)data;
    if (var->key && strcmp(var->key, "dolphin_renderer") == 0)
    {
      var->value = "Null";
      return true;
    }
    const char* override = var->key ? option_override(var->key) : NULL;
    if (override)
    {
      var->value = override;
      return true;
    }
    return false;  // everything else keeps its default
  }
  case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT:
  case RETRO_ENVIRONMENT_SET_PERFORMANCE_LEVEL:
  case RETRO_ENVIRONMENT_SET_INPUT_DESCRIPTORS:
  case RETRO_ENVIRONMENT_SET_SUPPORT_NO_GAME:
  case RETRO_ENVIRONMENT_SET_CONTROLLER_INFO:
  case RETRO_ENVIRONMENT_SET_GEOMETRY:
  case RETRO_ENVIRONMENT_SET_SYSTEM_AV_INFO:
    return true;
  default:
    return false;  // No hardware rendering or virtual file system.
  }
}

static void video_cb(const void* data, unsigned w, unsigned h, size_t pitch)
{
  (void)pitch;
  g_width = w;
  g_height = h;
  if (data)
    g_video_frames++;
  else
    g_dupe_frames++;
}

static void audio_cb(int16_t l, int16_t r) { (void)l; (void)r; g_audio_frames++; }
static size_t audio_batch_cb(const int16_t* d, size_t frames) { (void)d; g_audio_frames += frames; return frames; }
static void input_poll_cb(void) {}
static int16_t input_state_cb(unsigned p, unsigned d, unsigned i, unsigned id) { (void)p; (void)d; (void)i; (void)id; return 0; }

static double now(void)
{
  struct timespec ts;
  clock_gettime(CLOCK_MONOTONIC, &ts);
  return ts.tv_sec + ts.tv_nsec * 1e-9;
}

// Parses a whole positive int. long is 32-bit on wasm32: an out-of-range count saturates and
// sets ERANGE.
static bool parse_frames(const char* text, int* out)
{
  char* end;
  errno = 0;
  const long n = strtol(text, &end, 10);
  if (end == text || *end != '\0' || errno == ERANGE)
    return false;
  if (n < 1 || n > INT_MAX)
    return false;
  *out = (int)n;
  return true;
}

int main(int argc, char** argv)
{
  if (argc < 4)
  {
    fprintf(stderr, "usage: %s <system-dir> <save-dir> <game> [frames]\n", argv[0]);
    return 2;
  }
  g_system_dir = argv[1];
  g_save_dir = argv[2];
  int frames = 300;
  if (argc > 5)
    g_core_options = argv[5];
  if (argc > 4 && !parse_frames(argv[4], &frames))
  {
    fprintf(stderr, "usage: %s <system-dir> <save-dir> <game> [frames >= 1] [key=value,...]\n", argv[0]);
    return 2;
  }

  struct retro_system_info info;
  memset(&info, 0, sizeof(info));
  retro_get_system_info(&info);
  printf("library: %s %s (api %u)\n", info.library_name, info.library_version, retro_api_version());

  retro_set_environment(env_cb);
  retro_set_video_refresh(video_cb);
  retro_set_audio_sample(audio_cb);
  retro_set_audio_sample_batch(audio_batch_cb);
  retro_set_input_poll(input_poll_cb);
  retro_set_input_state(input_state_cb);
  retro_init();

  struct retro_game_info game = {argv[3], NULL, 0, NULL};
  if (!retro_load_game(&game))
  {
    fprintf(stderr, "retro_load_game failed\n");
    return 1;
  }
  struct retro_system_av_info av;
  memset(&av, 0, sizeof(av));
  retro_get_system_av_info(&av);
  printf("av: %ux%u @ %.3f fps, audio %.0f Hz\n", av.geometry.base_width, av.geometry.base_height,
         av.timing.fps, av.timing.sample_rate);

  const double t0 = now();
  for (int i = 0; i < frames; i++)
    retro_run();
  const double dt = now() - t0;
  // Null video draws nothing, so audio is the liveness signal. Count only audio from the run, not
  // teardown. The central processing unit (CPU) thread keeps pushing after the loop ends.
  const unsigned long run_audio_frames = g_audio_frames;

  printf("ran %d frames in %.3f s = %.2f frames/s; emulated speed %.1f%% (core fps %.2f); "
         "video frames %lu (dupes %lu) %ux%u, audio frames %lu\n",
         frames, dt, frames / dt, 100.0 * (frames / dt) / av.timing.fps, av.timing.fps,
         g_video_frames, g_dupe_frames, g_width, g_height, run_audio_frames);
  fflush(stdout);
  const unsigned jits = gcw_jit_stat(0), modules = gcw_jit_stat(1), blocks = gcw_jit_stat(2), rejected = gcw_jit_stat(3);
  printf("WasmJit: %u instance(s), %u module(s), %u block(s) translated, %u module(s) rejected\n", jits, modules,
         blocks, rejected);
  fflush(stdout);
  retro_unload_game();
  retro_deinit();
  if (run_audio_frames == 0)
  {
    fputs("SMOKE FAILED: no audio frames were produced\n", stderr);
    _exit(1);
  }
  // The core is WasmJit when dolphin_cpu_core is unset (the web default) or 6.
  const char* cpu_core = option_override("dolphin_cpu_core");
  const bool wasm_jit = !cpu_core || strcmp(cpu_core, "6") == 0;
  if (wasm_jit && (jits == 0 || blocks == 0 || modules == 0))
  {
    fputs("SMOKE FAILED: the CPU core is WasmJit but no block was translated\n", stderr);
    _exit(1);
  }
  if (rejected != 0)
  {
    fputs("SMOKE FAILED: WasmJit rejected a module\n", stderr);
    _exit(1);
  }
  puts("SMOKE OK");
  fflush(stdout);
  // Skip static destructors and atexit. The core is never torn down in the browser.
  // WebAssembly atexit handlers in the merged archive are not signature-clean under Node.
  _exit(0);
}
