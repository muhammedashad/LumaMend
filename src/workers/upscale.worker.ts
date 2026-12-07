import {
  NeuralUpscaleSession,
  downscaleBoxRgbaFast,
  type UpscaleExecutionProvider,
  type UpscaleModelKey,
} from '@/engine/neuralTiledUpscaler';

export type { UpscaleExecutionProvider, UpscaleModelKey };

export interface UpscaleWorkerProgress {
  jobId?: number;
  phase:
    | 'initializing'
    | 'downloading-model'
    | 'creating-session'
    | 'upscaling-tiles'
    | 'postprocessing'
    | 'ready'
    | 'error';
  provider: UpscaleExecutionProvider;
  progressPct: number;
  tileIndex?: number;
  tileCount?: number;
  message: string;
}

export interface UpscaleWorkerInitMsg {
  type: 'init';
  modelKey: UpscaleModelKey;
  modelUrl: string;
}

export interface UpscaleWorkerRunMsg {
  type: 'upscale';
  jobId: number;
  modelKey: UpscaleModelKey;
  modelUrl: string;
  scaleFactor: 1 | 2 | 4;
  width: number;
  height: number;
  rgbaBuffer: ArrayBuffer;
  hasAlpha: boolean;
  noiseReduction: number;
  artifactReduction: number;
  detailEnhancement: number;
  lowMemoryMode?: boolean;
  quietProgress?: boolean;
}

export type UpscaleWorkerInbound = UpscaleWorkerInitMsg | UpscaleWorkerRunMsg;

export type UpscaleWorkerOutbound =
  | { type: 'status'; status: UpscaleWorkerProgress }
  | {
      type: 'result';
      jobId: number;
      width: number;
      height: number;
      rgbaBuffer: ArrayBuffer;
      provider: UpscaleExecutionProvider;
      inferenceTimeMs: number;
      tileCount: number;
      tileSize: number;
    }
  | { type: 'error'; jobId?: number; message: string };

const sharedSession = new NeuralUpscaleSession();

function emitStatus(status: UpscaleWorkerProgress): void {
  self.postMessage({ type: 'status', status } satisfies UpscaleWorkerOutbound);
}

async function handleUpscaleJob(msg: UpscaleWorkerRunMsg): Promise<void> {
  const startedAt = performance.now();
  const srcRgba = new Uint8ClampedArray(msg.rgbaBuffer);
  const effectiveKey: UpscaleModelKey = msg.scaleFactor === 4 ? 'realesr-4x' : 'span-2x';
  const modelScale: 2 | 4 = effectiveKey === 'realesr-4x' ? 4 : 2;
  const quietProgress = Boolean(msg.quietProgress);

  if (!quietProgress) {
    emitStatus({
      jobId: msg.jobId,
      phase: 'creating-session',
      provider: sharedSession.getProvider(effectiveKey),
      progressPct: 8,
      message: 'Preparing neural super-resolution model…',
    });
  }

  const tel = await sharedSession.ensureSession(effectiveKey, msg.modelUrl, true);
  if (!quietProgress) {
    emitStatus({
      jobId: msg.jobId,
      phase: 'upscaling-tiles',
      provider: tel.provider,
      progressPct: 16,
      message:
        tel.provider === 'webgpu'
          ? 'Model initialized & warmed up (WebGPU).'
          : 'Model initialized (WebAssembly CPU fallback).',
    });
  }

  const res = await sharedSession.upscaleFrameTiled(srcRgba, msg.width, msg.height, {
    modelKey: effectiveKey,
    modelUrl: msg.modelUrl,
    modelScale,
    noiseReduction: msg.noiseReduction,
    artifactReduction: msg.artifactReduction,
    detailEnhancement: msg.detailEnhancement,
    lowMemoryMode: Boolean(msg.lowMemoryMode),
    overlapPx: 20,
    runPreFilter: true,
    hasAlpha: msg.hasAlpha,
    onTileProgress: (tileIndex, tileCount, provider) => {
      if (!quietProgress && (tileIndex === 1 || tileIndex % 2 === 0 || tileIndex === tileCount)) {
        emitStatus({
          jobId: msg.jobId,
          phase: 'upscaling-tiles',
          provider,
          progressPct: 18 + Math.round((tileIndex / tileCount) * 74),
          tileIndex,
          tileCount,
          message: `Processing tile ${tileIndex}/${tileCount} via ${
            provider === 'webgpu' ? 'WebGPU' : 'WebAssembly CPU'
          }…`,
        });
      }
    },
  });

  if (!quietProgress) {
    emitStatus({
      jobId: msg.jobId,
      phase: 'postprocessing',
      provider: res.provider,
      progressPct: 95,
      message:
        msg.scaleFactor === 1
          ? 'Downsampling neural enhancement cleanly back to exact native dimensions…'
          : 'Finalizing high-precision RGBA buffers…',
    });
  }

  const finalW = msg.width * msg.scaleFactor;
  const finalH = msg.height * msg.scaleFactor;
  const finalRgba =
    msg.scaleFactor === 1
      ? downscaleBoxRgbaFast(res.rgba, res.outWidth, res.outHeight, finalW, finalH)
      : res.rgba;

  const totalMs = Math.round(performance.now() - startedAt);
  const transferCopy = new Uint8ClampedArray(finalRgba);
  const transferBuf: ArrayBuffer = transferCopy.buffer;
  self.postMessage(
    {
      type: 'result',
      jobId: msg.jobId,
      width: finalW,
      height: finalH,
      rgbaBuffer: transferBuf,
      provider: res.provider,
      inferenceTimeMs: totalMs,
      tileCount: res.tileCount,
      tileSize: res.tileSize,
    } satisfies UpscaleWorkerOutbound,
    [transferBuf]
  );
}

self.onmessage = (event: MessageEvent<UpscaleWorkerInbound>) => {
  const msg = event.data;
  if (msg.type === 'init') {
    sharedSession
      .ensureSession(msg.modelKey, msg.modelUrl, true)
      .then((tel) => {
        emitStatus({
          phase: 'ready',
          provider: tel.provider,
          progressPct: 100,
          message: `Neural upscaling model ready (${tel.provider === 'webgpu' ? 'WebGPU' : 'WASM CPU'}).`,
        });
      })
      .catch((err) => {
        self.postMessage({
          type: 'error',
          message: err instanceof Error ? err.message : String(err),
        } satisfies UpscaleWorkerOutbound);
      });
    return;
  }

  handleUpscaleJob(msg).catch((err) => {
    self.postMessage({
      type: 'error',
      jobId: msg.jobId,
      message: err instanceof Error ? err.message : String(err),
    } satisfies UpscaleWorkerOutbound);
  });
};
