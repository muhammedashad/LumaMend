import { runLamaInpaintContextPatch, type AiExecutionProvider } from './lamaInpainter';
import { harmonizeInpaintedRegion } from './harmonizer';
import { computeContextPatchBounds } from './hybridPipeline';
import type {
  AiSegmentSummary,
  AiTransformersTaskRequest,
  AiTransformersWorkerOutbound,
  TfExecutionProvider,
  WhisperChunk,
} from '@/workers/aiTransformers.worker';

export type { AiSegmentSummary, TfExecutionProvider, WhisperChunk };

export interface AiProgressEvent {
  stage: 'downloading' | 'initializing' | 'running';
  progressPct: number;
  message: string;
}

export interface BackgroundRemovalResult {
  rgba: Uint8ClampedArray;
  alphaMask: Uint8Array;
  width: number;
  height: number;
  provider: TfExecutionProvider;
  inferenceTimeMs: number;
}

export interface DepthEstimationResult {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  provider: TfExecutionProvider;
  inferenceTimeMs: number;
}

export interface ImageSegmentationResult {
  overlayRgba: Uint8ClampedArray;
  segments: AiSegmentSummary[];
  width: number;
  height: number;
  provider: TfExecutionProvider;
  inferenceTimeMs: number;
}

export interface LocalOcrResult {
  text: string;
  confidence: number;
  wordCount: number;
  lineCount: number;
  language: string;
  processingTimeMs: number;
  lines: Array<{ text: string; confidence: number }>;
}

let tfWorker: Worker | null = null;
let tfJobSeq = 1;
const pendingTfJobs = new Map<
  number,
  {
    resolve: (msg: AiTransformersWorkerOutbound) => void;
    reject: (err: Error) => void;
    onProgress?: (ev: AiProgressEvent) => void;
  }
>();

function getTfWorker(): Worker {
  if (tfWorker) return tfWorker;
  const w = new Worker(new URL('../workers/aiTransformers.worker.ts', import.meta.url), {
    type: 'module',
  });
  w.onmessage = (ev: MessageEvent<AiTransformersWorkerOutbound>) => {
    const msg = ev.data;
    const job = pendingTfJobs.get(msg.jobId);
    if (!job) return;
    if (msg.type === 'progress') {
      job.onProgress?.({
        stage: msg.stage,
        progressPct: msg.progressPct,
        message: msg.message,
      });
      return;
    }
    pendingTfJobs.delete(msg.jobId);
    if (msg.type === 'error') {
      job.reject(new Error(msg.message));
      return;
    }
    job.resolve(msg);
  };
  w.onerror = (err) => {
    for (const [, j] of pendingTfJobs) {
      j.reject(new Error(err.message || 'Transformers AI worker terminated unexpectedly.'));
    }
    pendingTfJobs.clear();
    tfWorker = null;
  };
  tfWorker = w;
  return w;
}

export function cancelActiveAiJobs(): void {
  if (tfWorker) {
    tfWorker.terminate();
    tfWorker = null;
  }
  for (const [, job] of pendingTfJobs) {
    job.reject(new Error('Task cancelled by user.'));
  }
  pendingTfJobs.clear();
}

function dispatchTfJob(
  reqBuilder: (jobId: number) => { payload: AiTransformersTaskRequest; transfer: Transferable[] },
  onProgress?: (ev: AiProgressEvent) => void
): Promise<AiTransformersWorkerOutbound> {
  if (typeof Worker === 'undefined') {
    return Promise.reject(new Error('Web Workers are unavailable in this environment.'));
  }
  const worker = getTfWorker();
  const jobId = tfJobSeq++;
  const { payload, transfer } = reqBuilder(jobId);
  return new Promise((resolve, reject) => {
    pendingTfJobs.set(jobId, { resolve, reject, onProgress });
    worker.postMessage(payload, transfer);
  });
}

export async function runAiBackgroundRemoval(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: {
    modelId: 'Xenova/modnet' | 'onnx-community/BiRefNet_lite-ONNX';
    backgroundMode?: 'transparent' | 'solid' | 'blur';
    solidRgb?: [number, number, number];
    forceCpu?: boolean;
  },
  onProgress?: (ev: AiProgressEvent) => void
): Promise<BackgroundRemovalResult> {
  const copy = new Uint8ClampedArray(rgba);
  const res = await dispatchTfJob(
    (jobId) => ({
      payload: {
        type: 'bg-remove',
        jobId,
        rgbaBuffer: copy.buffer,
        width,
        height,
        modelId: options.modelId,
        forceCpu: options.forceCpu,
      },
      transfer: [copy.buffer],
    }),
    onProgress
  );

  if (res.type !== 'bg-remove-result') {
    throw new Error('Unexpected worker response for background removal.');
  }

  let outRgba = new Uint8ClampedArray(res.rgbaBuffer);
  const alphaMask = new Uint8Array(res.alphaMaskBuffer);

  if (options.backgroundMode === 'solid') {
    const bg = options.solidRgb ?? [255, 255, 255];
    const blended = new Uint8ClampedArray(outRgba.length);
    for (let p = 0; p < width * height; p++) {
      const i = p * 4;
      const a = alphaMask[p] / 255;
      const inv = 1 - a;
      blended[i] = Math.round(rgba[i] * a + bg[0] * inv);
      blended[i + 1] = Math.round(rgba[i + 1] * a + bg[1] * inv);
      blended[i + 2] = Math.round(rgba[i + 2] * a + bg[2] * inv);
      blended[i + 3] = 255;
    }
    outRgba = blended;
  } else if (options.backgroundMode === 'blur') {
    const blurredBg = blurRgbaFast(rgba, width, height, 6);
    const blended = new Uint8ClampedArray(outRgba.length);
    for (let p = 0; p < width * height; p++) {
      const i = p * 4;
      const a = alphaMask[p] / 255;
      const inv = 1 - a;
      blended[i] = Math.round(rgba[i] * a + blurredBg[i] * inv);
      blended[i + 1] = Math.round(rgba[i + 1] * a + blurredBg[i + 1] * inv);
      blended[i + 2] = Math.round(rgba[i + 2] * a + blurredBg[i + 2] * inv);
      blended[i + 3] = 255;
    }
    outRgba = blended;
  }

  return {
    rgba: outRgba,
    alphaMask,
    width: res.width,
    height: res.height,
    provider: res.provider,
    inferenceTimeMs: res.inferenceTimeMs,
  };
}

function blurRgbaFast(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number
): Uint8ClampedArray {
  const tmp = new Uint8ClampedArray(src.length);
  const out = new Uint8ClampedArray(src.length);
  const span = radius * 2 + 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = -radius; k <= radius; k++) {
        const xx = Math.max(0, Math.min(width - 1, x + k));
        const i = (y * width + xx) * 4;
        r += src[i];
        g += src[i + 1];
        b += src[i + 2];
      }
      const o = (y * width + x) * 4;
      tmp[o] = Math.round(r / span);
      tmp[o + 1] = Math.round(g / span);
      tmp[o + 2] = Math.round(b / span);
      tmp[o + 3] = 255;
    }
  }
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let k = -radius; k <= radius; k++) {
        const yy = Math.max(0, Math.min(height - 1, y + k));
        const i = (yy * width + x) * 4;
        r += tmp[i];
        g += tmp[i + 1];
        b += tmp[i + 2];
      }
      const o = (y * width + x) * 4;
      out[o] = Math.round(r / span);
      out[o + 1] = Math.round(g / span);
      out[o + 2] = Math.round(b / span);
      out[o + 3] = 255;
    }
  }
  return out;
}

export async function runAiDepthEstimation(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  palette: 'inferno' | 'grayscale',
  forceCpu = false,
  onProgress?: (ev: AiProgressEvent) => void
): Promise<DepthEstimationResult> {
  const copy = new Uint8ClampedArray(rgba);
  const res = await dispatchTfJob(
    (jobId) => ({
      payload: {
        type: 'depth',
        jobId,
        rgbaBuffer: copy.buffer,
        width,
        height,
        palette,
        forceCpu,
      },
      transfer: [copy.buffer],
    }),
    onProgress
  );
  if (res.type !== 'depth-result') throw new Error('Unexpected depth estimation response.');
  return {
    rgba: new Uint8ClampedArray(res.rgbaBuffer),
    width: res.width,
    height: res.height,
    provider: res.provider,
    inferenceTimeMs: res.inferenceTimeMs,
  };
}

export async function runAiImageSegmentation(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  forceCpu = false,
  onProgress?: (ev: AiProgressEvent) => void
): Promise<ImageSegmentationResult> {
  const copy = new Uint8ClampedArray(rgba);
  const res = await dispatchTfJob(
    (jobId) => ({
      payload: {
        type: 'segment',
        jobId,
        rgbaBuffer: copy.buffer,
        width,
        height,
        forceCpu,
      },
      transfer: [copy.buffer],
    }),
    onProgress
  );
  if (res.type !== 'segment-result') throw new Error('Unexpected image segmentation response.');
  return {
    overlayRgba: new Uint8ClampedArray(res.overlayRgbaBuffer),
    segments: res.segments,
    width: res.width,
    height: res.height,
    provider: res.provider,
    inferenceTimeMs: res.inferenceTimeMs,
  };
}

export async function runAiObjectCleanup(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  fullMaskBinary: Uint8Array,
  textureMatching = 80
): Promise<{
  rgba: Uint8ClampedArray;
  provider: AiExecutionProvider;
  inferenceTimeMs: number;
  editedPixels: number;
}> {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (fullMaskBinary[y * width + x] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    throw new Error('Paint a brush mask over the area you want to reconstruct first.');
  }

  const roi = {
    x: minX,
    y: minY,
    width: maxX - minX + 1,
    height: maxY - minY + 1,
  };

  const ctxBounds = computeContextPatchBounds(width, height, roi);
  const patchRgba = new Uint8ClampedArray(ctxBounds.width * ctxBounds.height * 4);
  const patchMask = new Uint8Array(ctxBounds.width * ctxBounds.height);
  const roiMask = new Uint8Array(roi.width * roi.height);

  for (let y = 0; y < ctxBounds.height; y++) {
    const sy = ctxBounds.y + y;
    const srcStart = (sy * width + ctxBounds.x) * 4;
    patchRgba.set(rgba.subarray(srcStart, srcStart + ctxBounds.width * 4), y * ctxBounds.width * 4);
    for (let x = 0; x < ctxBounds.width; x++) {
      const sx = ctxBounds.x + x;
      const hit = fullMaskBinary[sy * width + sx] > 0 ? 1 : 0;
      patchMask[y * ctxBounds.width + x] = hit;
      if (sx >= roi.x && sx < roi.x + roi.width && sy >= roi.y && sy < roi.y + roi.height) {
        roiMask[(sy - roi.y) * roi.width + (sx - roi.x)] = hit;
      }
    }
  }

  const aiRes = await runLamaInpaintContextPatch(
    patchRgba,
    patchMask,
    ctxBounds.width,
    ctxBounds.height
  );

  const rawCand = new Uint8ClampedArray(rgba);
  let editedPixels = 0;
  for (let y = 0; y < ctxBounds.height; y++) {
    for (let x = 0; x < ctxBounds.width; x++) {
      if (!patchMask[y * ctxBounds.width + x]) continue;
      const d = ((ctxBounds.y + y) * width + (ctxBounds.x + x)) * 4;
      const s = (y * ctxBounds.width + x) * 4;
      rawCand[d] = aiRes.rgba[s];
      rawCand[d + 1] = aiRes.rgba[s + 1];
      rawCand[d + 2] = aiRes.rgba[s + 2];
      editedPixels++;
    }
  }

  const harmonized = harmonizeInpaintedRegion(
    rgba,
    rawCand,
    width,
    height,
    roi,
    roiMask,
    'general',
    textureMatching,
    true
  );

  return {
    rgba: harmonized,
    provider: aiRes.provider,
    inferenceTimeMs: aiRes.inferenceTimeMs,
    editedPixels,
  };
}

export async function runLocalOcr(
  imageInput: File | Blob | string,
  language = 'eng',
  onProgress?: (pct: number, status: string) => void,
  signal?: AbortSignal
): Promise<LocalOcrResult> {
  if (signal?.aborted) {
    throw new Error('Task cancelled by user.');
  }
  const startedAt = performance.now();
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker(language, 1, {
    logger: (m: { status: string; progress: number }) => {
      if (typeof m.progress === 'number') {
        onProgress?.(Math.round(m.progress * 100), m.status || 'Running OCR...');
      }
    },
  });

  let aborted = false;
  const onAbort = () => {
    aborted = true;
    void worker.terminate().catch(() => undefined);
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const result = await worker.recognize(imageInput);
    if (aborted || signal?.aborted) {
      throw new Error('Task cancelled by user.');
    }
    const rawData = result.data as unknown as {
      text: string;
      confidence: number;
      words?: Array<{ text: string }>;
      lines?: Array<{ text: string; confidence: number }>;
    };
    const text = (rawData.text || '').trim();
    const lines = (rawData.lines ?? []).map((l) => ({
      text: (l.text || '').trim(),
      confidence: Number((l.confidence ?? 0).toFixed(1)),
    }));
    return {
      text,
      confidence: Number((rawData.confidence ?? 0).toFixed(1)),
      wordCount: rawData.words?.length ?? (text ? text.split(/\s+/).length : 0),
      lineCount: lines.length || (text ? text.split('\n').length : 0),
      language,
      processingTimeMs: Math.round(performance.now() - startedAt),
      lines,
    };
  } catch (err) {
    if (aborted || signal?.aborted) {
      throw new Error('Task cancelled by user.', { cause: err });
    }
    throw err;
  } finally {
    signal?.removeEventListener('abort', onAbort);
    await worker.terminate().catch(() => undefined);
  }
}

export interface WhisperTranscriptionResult {
  text: string;
  chunks: WhisperChunk[];
  srtText: string;
  vttText: string;
  provider: TfExecutionProvider;
  inferenceTimeMs: number;
}

function formatSubTime(sec: number, vtt = false): string {
  const s = Math.max(0, sec);
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = Math.floor(s % 60);
  const ms = Math.round((s - Math.floor(s)) * 1000);
  const sep = vtt ? '.' : ',';
  return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}${sep}${String(ms).padStart(3, '0')}`;
}

export async function runLocalWhisperAsr(
  pcm16k: Float32Array,
  forceCpu = false,
  onProgress?: (ev: AiProgressEvent) => void
): Promise<WhisperTranscriptionResult> {
  const copy = new Float32Array(pcm16k);
  const res = await dispatchTfJob(
    (jobId) => ({
      payload: {
        type: 'asr',
        jobId,
        pcm16kBuffer: copy.buffer,
        forceCpu,
      },
      transfer: [copy.buffer],
    }),
    onProgress
  );
  if (res.type !== 'asr-result') throw new Error('Unexpected response from Whisper ASR worker.');

  const chunks = res.chunks.length
    ? res.chunks
    : [{ timestamp: [0, null] as [number, number | null], text: res.text }];

  const srtText = chunks
    .map((c, idx) => {
      const t0 = c.timestamp[0] ?? 0;
      const t1 = c.timestamp[1] ?? t0 + 4;
      return `${idx + 1}\n${formatSubTime(t0, false)} --> ${formatSubTime(t1, false)}\n${c.text.trim()}`;
    })
    .join('\n\n');

  const vttText =
    'WEBVTT\n\n' +
    chunks
      .map((c) => {
        const t0 = c.timestamp[0] ?? 0;
        const t1 = c.timestamp[1] ?? t0 + 4;
        return `${formatSubTime(t0, true)} --> ${formatSubTime(t1, true)}\n${c.text.trim()}`;
      })
      .join('\n\n');

  return {
    text: res.text,
    chunks,
    srtText,
    vttText,
    provider: res.provider,
    inferenceTimeMs: res.inferenceTimeMs,
  };
}
