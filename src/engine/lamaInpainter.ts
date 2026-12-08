import type {
  AiExecutionProvider,
  InpaintWorkerInbound,
  InpaintWorkerOutbound,
  InpaintWorkerProgress,
} from '@/workers/inpaint.worker';

export type { AiExecutionProvider, InpaintWorkerProgress };

export const DEFAULT_LAMA_MODEL_URL =
  import.meta.env.VITE_LAMA_MODEL_URL || '/models/lama_int4_int8_r4.onnx';

type StatusListener = (status: InpaintWorkerProgress) => void;

let workerInstance: Worker | null = null;
let jobCounter = 1;
const pendingJobs = new Map<
  number,
  {
    resolve: (res: { rgba: Uint8ClampedArray; provider: AiExecutionProvider; inferenceTimeMs: number }) => void;
    reject: (err: Error) => void;
  }
>();

const statusListeners = new Set<StatusListener>();
let latestStatus: InpaintWorkerProgress = {
  stage: 'ready',
  provider:
    typeof navigator !== 'undefined' && 'gpu' in navigator
      ? 'webgpu'
      : typeof WebAssembly !== 'undefined'
        ? 'wasm'
        : 'unavailable',
  progressPct: 0,
  loadedBytes: 0,
  totalBytes: 0,
  message:
    typeof navigator !== 'undefined' && 'gpu' in navigator
      ? 'WebGPU hardware acceleration available (model loads on first AI pass)'
      : typeof WebAssembly !== 'undefined'
        ? 'WebAssembly CPU fallback ready (WebGPU unavailable in this browser)'
        : 'ONNX AI Worker unavailable in current environment',
};

function notifyStatus(status: InpaintWorkerProgress): void {
  latestStatus = status;
  for (const listener of statusListeners) {
    listener(status);
  }
}

export function getAiEngineStatus(): InpaintWorkerProgress {
  return latestStatus;
}

export function subscribeAiEngineStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(latestStatus);
  return () => {
    statusListeners.delete(listener);
  };
}

export function isAiWorkerSupported(): boolean {
  return typeof Worker !== 'undefined' && typeof WebAssembly !== 'undefined';
}

function getOrCreateWorker(): Worker {
  if (workerInstance) return workerInstance;
  const worker = new Worker(new URL('../workers/inpaint.worker.ts', import.meta.url), {
    type: 'module',
  });
  worker.onmessage = (ev: MessageEvent<InpaintWorkerOutbound>) => {
    const msg = ev.data;
    if (msg.type === 'status') {
      notifyStatus(msg.status);
    } else if (msg.type === 'result') {
      const pending = pendingJobs.get(msg.jobId);
      if (pending) {
        pendingJobs.delete(msg.jobId);
        pending.resolve({
          rgba: new Uint8ClampedArray(msg.rgbaBuffer),
          provider: msg.provider,
          inferenceTimeMs: msg.inferenceTimeMs,
        });
      }
    } else if (msg.type === 'error') {
      if (msg.jobId !== undefined) {
        const pending = pendingJobs.get(msg.jobId);
        if (pending) {
          pendingJobs.delete(msg.jobId);
          pending.reject(new Error(msg.message));
        }
      }
    }
  };
  worker.onerror = (err) => {
    for (const [, p] of pendingJobs) {
      p.reject(new Error(err.message || 'AI inpainting worker error.'));
    }
    pendingJobs.clear();
    workerInstance = null;
  };
  workerInstance = worker;
  return worker;
}

export function preloadLamaModel(modelUrl = DEFAULT_LAMA_MODEL_URL): void {
  if (!isAiWorkerSupported()) return;
  const worker = getOrCreateWorker();
  worker.postMessage({ type: 'init', modelUrl } satisfies InpaintWorkerInbound);
}

/**
 * Runs real ONNX Runtime Web (WebGPU or WASM CPU fallback) LaMa neural structure inpainting
 * on an extracted high-resolution context patch inside an off-thread Web Worker.
 */
export async function runLamaInpaintContextPatch(
  patchRgba: Uint8ClampedArray,
  patchMask: Uint8Array,
  patchWidth: number,
  patchHeight: number,
  modelUrl = DEFAULT_LAMA_MODEL_URL
): Promise<{
  rgba: Uint8ClampedArray;
  provider: AiExecutionProvider;
  inferenceTimeMs: number;
}> {
  if (!isAiWorkerSupported()) {
    throw new Error('Browser Web Worker / WebAssembly runtime is unavailable for ONNX inference.');
  }

  const worker = getOrCreateWorker();
  const jobId = jobCounter++;
  const rgbaCopy = new Uint8ClampedArray(patchRgba);
  const maskCopy = new Uint8Array(patchMask);

  return new Promise((resolve, reject) => {
    pendingJobs.set(jobId, { resolve, reject });
    worker.postMessage(
      {
        type: 'run',
        jobId,
        modelUrl,
        patchWidth,
        patchHeight,
        rgbaBuffer: rgbaCopy.buffer,
        maskBuffer: maskCopy.buffer,
      } satisfies InpaintWorkerInbound,
      [rgbaCopy.buffer, maskCopy.buffer]
    );
  });
}

export function cancelLamaInpaint(): void {
  if (workerInstance) {
    workerInstance.terminate();
    workerInstance = null;
  }
  for (const [, p] of pendingJobs) {
    p.reject(new Error('Task cancelled by user.'));
  }
  pendingJobs.clear();
  notifyStatus({
    ...latestStatus,
    stage: 'initializing',
    progressPct: 0,
    message: 'Inpainting task cancelled.',
  });
}
