// perf-bench: a small GameCube program that loads the CPU and the graphics pipe like a game does,
// so the core's "[dolphin-perf]" readout can be compared between builds (see ../README.md, "Speed").
// Every frame it runs a fixed amount of integer, memory and paired-single work, then draws
// BENCH_TRIS colored triangles and waits for the vertical blank. On real hardware it runs at full
// speed; in an emulator the reported game speed shows how much of that work the emulator keeps up with.
#include <gccore.h>
#include <malloc.h>
#include <string.h>

#ifndef BENCH_INT_ITERS
#define BENCH_INT_ITERS 200000  // about 1.6 million instructions a frame
#endif
#ifndef BENCH_MTX
#define BENCH_MTX 2000
#endif
#ifndef BENCH_TRIS
#define BENCH_TRIS 3000
#endif
#define FIFO_SIZE (256 * 1024)
#define WORK_WORDS (64 * 1024)

static u32 work[WORK_WORDS];
static Mtx mtx_a, mtx_b;
volatile u32 bench_sink;

static void cpu_work(u32 frame)
{
  u32 x = frame * 2654435761u;
  for (u32 i = 0; i < BENCH_INT_ITERS; i++)
  {
    x = x * 1664525u + 1013904223u;
    work[(x >> 16) & (WORK_WORDS - 1)] += x ^ i;
  }
  for (u32 i = 0; i < BENCH_MTX; i++)
    guMtxConcat(mtx_a, mtx_b, i & 1 ? mtx_a : mtx_b);
  guMtxRotDeg(mtx_a, 'z', (f32)(frame & 255));
  bench_sink = x ^ work[frame & (WORK_WORDS - 1)];
}

static void draw(u32 frame)
{
  GX_Begin(GX_TRIANGLES, GX_VTXFMT0, 3 * BENCH_TRIS);
  for (u32 t = 0; t < BENCH_TRIS; t++)
  {
    const f32 x = (f32)((t * 37 + frame * 3) % 600);
    const f32 y = (f32)((t * 53) % 440);
    const u32 c = 0xFF000000u | (t * 2654435761u >> 8);
    GX_Position3f32(x, y, 0.0f);
    GX_Color1u32(c);
    GX_Position3f32(x + 40.0f, y, 0.0f);
    GX_Color1u32(c);
    GX_Position3f32(x, y + 40.0f, 0.0f);
    GX_Color1u32(c);
  }
  GX_End();
}

int main(void)
{
  VIDEO_Init();
  GXRModeObj* rmode = VIDEO_GetPreferredMode(NULL);
  void* xfb[2] = {MEM_K0_TO_K1(SYS_AllocateFramebuffer(rmode)),
                  MEM_K0_TO_K1(SYS_AllocateFramebuffer(rmode))};
  VIDEO_Configure(rmode);
  VIDEO_SetNextFramebuffer(xfb[0]);
  VIDEO_SetBlack(FALSE);
  VIDEO_Flush();
  VIDEO_WaitVSync();
  if (rmode->viTVMode & VI_NON_INTERLACE)
    VIDEO_WaitVSync();

  void* fifo = memalign(32, FIFO_SIZE);
  memset(fifo, 0, FIFO_SIZE);
  GX_Init(fifo, FIFO_SIZE);
  GXColor background = {0x10, 0x10, 0x30, 0xFF};
  GX_SetCopyClear(background, 0x00FFFFFF);
  GX_SetViewport(0, 0, rmode->fbWidth, rmode->efbHeight, 0, 1);
  const f32 yscale = GX_GetYScaleFactor(rmode->efbHeight, rmode->xfbHeight);
  const u32 xfb_height = GX_SetDispCopyYScale(yscale);
  GX_SetScissor(0, 0, rmode->fbWidth, rmode->efbHeight);
  GX_SetDispCopySrc(0, 0, rmode->fbWidth, rmode->efbHeight);
  GX_SetDispCopyDst(rmode->fbWidth, xfb_height);
  GX_SetCopyFilter(rmode->aa, rmode->sample_pattern, GX_TRUE, rmode->vfilter);
  GX_SetFieldMode(rmode->field_rendering,
                  (rmode->viHeight == 2 * rmode->xfbHeight) ? GX_ENABLE : GX_DISABLE);
  GX_SetCullMode(GX_CULL_NONE);
  GX_SetDispCopyGamma(GX_GM_1_0);

  Mtx44 projection;
  guOrtho(projection, 0, 479, 0, 639, 0, 300);
  GX_LoadProjectionMtx(projection, GX_ORTHOGRAPHIC);
  Mtx view;
  guMtxIdentity(view);
  GX_LoadPosMtxImm(view, GX_PNMTX0);
  guMtxIdentity(mtx_a);
  guMtxIdentity(mtx_b);

  GX_ClearVtxDesc();
  GX_SetVtxDesc(GX_VA_POS, GX_DIRECT);
  GX_SetVtxDesc(GX_VA_CLR0, GX_DIRECT);
  GX_SetVtxAttrFmt(GX_VTXFMT0, GX_VA_POS, GX_POS_XYZ, GX_F32, 0);
  GX_SetVtxAttrFmt(GX_VTXFMT0, GX_VA_CLR0, GX_CLR_RGBA, GX_RGBA8, 0);
  GX_SetNumChans(1);
  GX_SetNumTexGens(0);
  GX_SetTevOrder(GX_TEVSTAGE0, GX_TEXCOORDNULL, GX_TEXMAP_NULL, GX_COLOR0A0);
  GX_SetTevOp(GX_TEVSTAGE0, GX_PASSCLR);

  u32 fb = 0;
  for (u32 frame = 0;; frame++)
  {
    cpu_work(frame);
    draw(frame);
    GX_SetZMode(GX_TRUE, GX_LEQUAL, GX_TRUE);
    GX_SetColorUpdate(GX_TRUE);
    GX_CopyDisp(xfb[fb], GX_TRUE);
    GX_DrawDone();
    VIDEO_SetNextFramebuffer(xfb[fb]);
    VIDEO_Flush();
    VIDEO_WaitVSync();
    fb ^= 1;
  }
}
