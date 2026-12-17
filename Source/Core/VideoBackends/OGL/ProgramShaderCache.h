// Copyright 2011 Dolphin Emulator Project
// SPDX-License-Identifier: GPL-2.0-or-later

#pragma once

#include <atomic>
#include <memory>
#include <mutex>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "Common/GL/GLExtensions/GLExtensions.h"
#include "VideoCommon/AsyncShaderCompiler.h"

namespace OGL
{
class OGLShader;
class GLVertexFormat;
class StreamBuffer;

struct SHADER
{
  void Destroy()
  {
    DestroyShaders();
    if (glprogid)
    {
      glDeleteProgram(glprogid);
      glprogid = 0;
    }
  }

  GLuint vsid = 0;
  GLuint gsid = 0;
  GLuint psid = 0;
  GLuint glprogid = 0;

  void SetProgramVariables();
  void SetProgramBindings(bool is_compute);
  void Bind() const;
  void DestroyShaders();
};

struct PipelineProgramKey
{
  u64 vertex_shader_id;
  u64 geometry_shader_id;
  u64 pixel_shader_id;

  bool operator==(const PipelineProgramKey& rhs) const;
  bool operator<(const PipelineProgramKey& rhs) const;
};

struct PipelineProgramKeyHash
{
  std::size_t operator()(const PipelineProgramKey& key) const;
};

struct PipelineProgram
{
  PipelineProgramKey key{};
  SHADER shader;
  std::atomic_size_t reference_count{1};
  bool binary_retrieved = false;
  // Linked under a DeferredCheckScope and not yet checked. Nothing may draw with it until
  // ProgramShaderCache::FinishPendingProgram has run.
  bool link_pending = false;
};

// Shaders and programs whose compile or link was started under a DeferredCheckScope and whose
// result has not been checked yet.
struct PendingCompiles
{
  std::vector<std::pair<GLuint, GLenum>> shaders;  // shader object, shader type
  std::vector<PipelineProgram*> programs;

  bool empty() const { return shaders.empty() && programs.empty(); }
};

class ProgramShaderCache
{
public:
  static void BindVertexFormat(const GLVertexFormat* vertex_format);
  static void ReBindVertexFormat();
  // The vertex array this cache last bound, or 0 when it does not know.
  static GLuint GetLastVertexArray() { return s_last_VAO; }
  static bool IsValidVertexFormatBound();
  static void InvalidateVertexFormat();
  static void InvalidateVertexFormatIfBound(GLuint vao);
  static void InvalidateLastProgram();

  static bool CompileComputeShader(SHADER& shader, std::string_view code);
  static GLuint CompileSingleShader(GLenum type, std::string_view code);
  static bool CheckShaderCompileResult(GLuint id, GLenum type, std::string_view code);
  static bool CheckProgramLinkResult(GLuint id, std::string_view vcode, std::string_view pcode,
                                     std::string_view gcode);
  static StreamBuffer* GetUniformBuffer();
  static u32 GetUniformBufferAlignment();
  static void UploadConstants();
  static void UploadConstants(const void* data, u32 data_size);

  static void Init();
  static void Shutdown();
  static void CreateHeader();

  // This counter increments with each shader object allocated, in order to give it a unique ID.
  // Since the shaders can be destroyed after a pipeline is created, we can't use the shader pointer
  // as a key for GL programs. For the same reason, we can't use the GL objects either. This ID is
  // guaranteed to be unique for the emulation session, even if the memory allocator or GL driver
  // re-uses pointers, therefore we won't have any collisions where the shaders attached to a
  // pipeline do not match the pipeline configuration.
  static u64 GenerateShaderID();

  static PipelineProgram* GetPipelineProgram(const GLVertexFormat* vertex_format,
                                             const OGLShader* vertex_shader,
                                             const OGLShader* geometry_shader,
                                             const OGLShader* pixel_shader, const void* cache_data,
                                             size_t cache_data_size);
  static void ReleasePipelineProgram(PipelineProgram* prog);

  // While one of these is alive, shader compiles and program links on this thread are started
  // but not checked. They are recorded in `pending` instead, so that the caller can check them
  // once the driver reports them complete, without blocking on them now.
  class DeferredCheckScope
  {
  public:
    explicit DeferredCheckScope(PendingCompiles* pending);
    ~DeferredCheckScope();
    DeferredCheckScope(const DeferredCheckScope&) = delete;
    DeferredCheckScope& operator=(const DeferredCheckScope&) = delete;

  private:
    PendingCompiles* m_previous;
  };

  // True once the driver reports every compile and link in `pending` complete, so that checking
  // them won't block. Needs KHR_parallel_shader_compile.
  static bool ArePendingCompilesComplete(const PendingCompiles& pending);
  // Checks every compile and link in `pending`, blocking on any that are still running.
  static void FinishPendingCompiles(PendingCompiles& pending);
  static void FinishPendingProgram(PipelineProgram* prog);

private:
  using PipelineProgramMap =
      std::unordered_map<PipelineProgramKey, std::unique_ptr<PipelineProgram>,
                         PipelineProgramKeyHash>;

  static void CreateAttributelessVAO();
  static PipelineProgram* AddProgramReference(PipelineProgram* prog);

  static PipelineProgramMap s_pipeline_programs;
  static std::mutex s_pipeline_program_lock;

  static u32 s_ubo_buffer_size;
  static s32 s_ubo_align;

  static GLuint s_attributeless_VBO;
  static GLuint s_attributeless_VAO;
  static GLuint s_last_VAO;
};

class SharedContextAsyncShaderCompiler : public VideoCommon::AsyncShaderCompiler
{
protected:
  bool WorkerThreadInitMainThread(void** param) override;
  bool WorkerThreadInitWorkerThread(void* param) override;
  void WorkerThreadExit(void* param) override;
};

// With no worker threads, starts each compile when it is queued and hands the work item over
// only once the driver reports it complete (KHR_parallel_shader_compile), so the thread that
// queued it never waits on the compiler. WebGL has no shared contexts, so this is how the web
// build compiles shaders in the background.
class ParallelCompileAsyncShaderCompiler final : public SharedContextAsyncShaderCompiler
{
protected:
  void QueueOnCallingThread(WorkItemPtr item) override;
  void PollCallingThreadWork(bool wait) override;
  bool HasCallingThreadWork() const override;
  void ClearCallingThreadWork() override;

private:
  struct StartedItem
  {
    WorkItemPtr item;
    PendingCompiles pending;
  };
  std::vector<StartedItem> m_started_items;
};

}  // namespace OGL
