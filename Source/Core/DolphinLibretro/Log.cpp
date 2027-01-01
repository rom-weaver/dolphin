
#include "Common/Logging/Log.h"
#include "Common/Logging/LogManager.h"
#include "DolphinLibretro/Log.h"
#include "DolphinLibretro/Common/Options.h"
#if defined(ANDROID)
#include <android/log.h>
#endif

namespace Libretro
{
extern retro_environment_t environ_cb;
unsigned msg_interface_version = 0;
namespace Log
{
class LogListener : public Common::Log::LogListener
{
public:
  LogListener(retro_log_printf_t log);
  ~LogListener() override;
  void Log(Common::Log::LogLevel level, const char* text) override;

private:
  retro_log_printf_t m_log;
};

static std::unique_ptr<LogListener> logListener;

void Init()
{
  struct retro_log_callback log = {};
  if (environ_cb(RETRO_ENVIRONMENT_GET_LOG_INTERFACE, &log) && log.log)
    logListener = std::make_unique<LogListener>(log.log);

  if(logListener)
  {
    Common::Log::LogManager::GetInstance()->RegisterListener(
      Common::Log::LogListener::CUSTOM_LISTENER,
      std::unique_ptr<Common::Log::LogListener>(std::move(logListener))
    );
    Common::Log::LogManager::GetInstance()->EnableListener(Common::Log::LogListener::CUSTOM_LISTENER, true);
    Common::Log::LogManager::GetInstance()->EnableListener(Common::Log::LogListener::LISTENER::CONSOLE_LISTENER, false);
  }
}

void Shutdown()
{
  logListener.reset();
}

void ApplyLevel()
{
  using Common::Log::LogType;
  namespace Option = Libretro::Options::main_interface;

#if defined(_DEBUG)
  constexpr auto level = Common::Log::LogLevel::LDEBUG;
#else
  const auto level = static_cast<Common::Log::LogLevel>(Libretro::Options::GetCached<int>(
      Option::LOG_LEVEL, static_cast<int>(Common::Log::LogLevel::LINFO)));
#endif
  auto* const manager = Common::Log::LogManager::GetInstance();
  manager->SetConfigLogLevel(level);

  const auto enable = [manager](LogType type, const char* option, bool enabled) {
    manager->SetEnable(type, Libretro::Options::GetCached<bool>(option, enabled));
  };
  enable(LogType::BOOT, Option::LOG_BOOT, true);
  enable(LogType::CORE, Option::LOG_CORE, true);
  enable(LogType::VIDEO, Option::LOG_VIDEO, true);
  enable(LogType::COMMON, Option::LOG_COMMON, true);
  enable(LogType::HOST_GPU, Option::LOG_HOST_GPU, false);
  enable(LogType::MEMMAP, Option::LOG_MEMMAP, false);
  enable(LogType::DSPINTERFACE, Option::LOG_DSPINTERFACE, false);
  enable(LogType::DSPHLE, Option::LOG_DSPHLE, false);
  enable(LogType::DSPLLE, Option::LOG_DSPLLE, false);
  enable(LogType::DSP_MAIL, Option::LOG_DSP_MAIL, false);

#if defined(__EMSCRIPTEN__)
  // What the game itself prints, such as the reason why it stops.
  manager->SetEnable(LogType::OSREPORT, true);
  manager->SetEnable(LogType::OSREPORT_HLE, true);

  // What a game that stays black last did: the files it read, its disc commands and its sound program.
  if (level == Common::Log::LogLevel::LDEBUG)
  {
    for (const LogType type :
         {LogType::DISCIO, LogType::DSPHLE, LogType::DVDINTERFACE, LogType::DYNA_REC,
          LogType::EXPANSIONINTERFACE, LogType::FILEMON, LogType::HOST_GPU, LogType::MEMMAP,
          LogType::OSHLE, LogType::POWERPC, LogType::PROCESSORINTERFACE, LogType::SERIALINTERFACE})
    {
      manager->SetEnable(type, true);
    }
  }
#endif
}

LogListener::LogListener(retro_log_printf_t log) : m_log(log)
{
  ApplyLevel();
}

LogListener::~LogListener()
{
  auto* mgr = Common::Log::LogManager::GetInstance();
  if (!mgr)
    return;

  mgr->EnableListener(Common::Log::LogListener::CUSTOM_LISTENER, false);
  mgr->EnableListener(Common::Log::LogListener::LISTENER::CONSOLE_LISTENER, true);
  mgr->RegisterListener(Common::Log::LogListener::LISTENER::CONSOLE_LISTENER, nullptr);
}

void LogListener::Log(Common::Log::LogLevel level, const char* text)
{
  switch (level)
  {
  case Common::Log::LogLevel::LDEBUG:
    m_log(RETRO_LOG_DEBUG, "%s", text);
    break;
  case Common::Log::LogLevel::LWARNING:
    m_log(RETRO_LOG_WARN, "%s", text);
    break;
  case Common::Log::LogLevel::LERROR:
    m_log(RETRO_LOG_ERROR, "%s", text);
    break;
  case Common::Log::LogLevel::LNOTICE:
  case Common::Log::LogLevel::LINFO:
  default:
    m_log(RETRO_LOG_INFO, "%s", text);
    break;
  }
#if defined(ANDROID) && defined(_DEBUG)
  __android_log_print(ANDROID_LOG_INFO, "DolphinEmuLibretro", "%s", text);
#endif
}

retro_log_level GetRetroLogLevel(Common::Log::LogLevel level)
{
  switch(level)
  {
    case Common::Log::LogLevel::LNOTICE:
      return retro_log_level::RETRO_LOG_INFO;
    case Common::Log::LogLevel::LERROR:
      return retro_log_level::RETRO_LOG_ERROR;
    case Common::Log::LogLevel::LWARNING:
      return retro_log_level::RETRO_LOG_WARN;
    case Common::Log::LogLevel::LINFO:
      return retro_log_level::RETRO_LOG_INFO;
    case Common::Log::LogLevel::LDEBUG:
      return retro_log_level::RETRO_LOG_DEBUG;
  }

  return retro_log_level::RETRO_LOG_INFO;
}

retro_log_level GetRetroLogLevelForMsgType(Common::MsgType level)
{
  switch(level)
  {
    case Common::MsgType::Information:
      return retro_log_level::RETRO_LOG_INFO;
    case Common::MsgType::Question:
      return retro_log_level::RETRO_LOG_INFO;
    case Common::MsgType::Warning:
      return retro_log_level::RETRO_LOG_WARN;
    case Common::MsgType::Critical:
      return retro_log_level::RETRO_LOG_ERROR;
  }

  return retro_log_level::RETRO_LOG_INFO;
}

void DoLogFrontEnd(retro_log_level level, const char* text, unsigned int duration)
{
  if (msg_interface_version >= 1)
  {
    struct retro_message_ext message = {
        text,
        duration,
        3, // priority
        level,
        RETRO_MESSAGE_TARGET_ALL,
        RETRO_MESSAGE_TYPE_NOTIFICATION,
        -1 // progress
    };

    environ_cb(RETRO_ENVIRONMENT_SET_MESSAGE_EXT, &message);
  }
  else
  {
    struct retro_message message = {
      text,
      180 // frames
    };

    environ_cb(RETRO_ENVIRONMENT_SET_MESSAGE, &message);
  }
}

void LogFrontEnd(Common::Log::LogLevel level, const char* text, unsigned int duration)
{
  DoLogFrontEnd(GetRetroLogLevel(level), text, duration);
}

void LogFrontEnd(Common::MsgType style, const char* caption, const char* text, unsigned int duration)
{
  char message[1024];

  if (text && std::string(text) == "Failed to create shared context for shader compiling.")
    return; // ignore

  snprintf(message, sizeof(message), "%s - %s",
         caption ? caption : "",
         text ? text : "");

  DoLogFrontEnd(GetRetroLogLevelForMsgType(style), message, duration);
}

}  // namespace Log
}  // namespace Libretro
