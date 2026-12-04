import * as ort from 'onnxruntime-web/webgpu';

export type AiExecutionProvider = 'webgpu' | 'wasm' | 'unavailable';

export interface InpaintWorkerProgress {
  stage: 'downloading' | 'initializing' | 'running' | 'ready';
  provider: AiExecutionProvider;
  progressPct: number;
  loadedBytes: number;
  totalBytes: number;
  message: string;
}

export interface InpaintWorkerInitMsg {
  type: 'init';
  modelUrl: string;
}

export interface InpaintWorkerRunMsg {
  type: 'run';
  jobId: number;
  modelUrl: string;
  patchWidth: number;
  patchHeight: number;
  rgbaBuffer: ArrayBuffer;
  maskBuffer: ArrayBuffer;
}

export type InpaintWorkerInbound = InpaintWorkerInitMsg | InpaintWorkerRunMsg;

export type InpaintWorkerOutbound =
  | { type: 'status'; status: InpaintWorkerProgress }
  | {
      type: 'result';
      jobId: number;
      rgbaBuffer: ArrayBuffer;
      provider: AiExecutionProvider;
      inferenceTimeMs: number;
    }
  | { type: 'error'; jobId?: number; message: string };

const CACHE_NAME = 'lumamend-onnx-models-v1';
const LAMA_SIZE = 512;

let cachedSession: ort.InferenceSession | null = null;
let cachedModelUrl: string | null = null;
let activeProvider: AiExecutionProvider = 'unavailable';
let sessionPromise: Promise<{
  session: ort.InferenceSession;
  provider: AiExecutionProvider;
}> | null = null;
let sessionPromiseUrl: string | null = null;
let workerQueue: Promise<void> = Promise.resolve();

function emitStatus(status: InpaintWorkerProgress): void {
  self.postMessage({ type: 'status', status } satisfies InpaintWorkerOutbound);
}

function clampEdgeIndex(idx: number, limit: number): number {
  return idx < 0 ? 0 : idx >= limit ? limit - 1 : idx;
}

async function fetchModelWithProgress(url: string): Promise<Uint8Array> {
  // Check browser CacheStorage first so repeated sessions load immediately offline
  if (typeof caches !== 'undefined') {
    try {
      const cache = await caches.open(CACHE_NAME);
      const hit = await cache.match(url);
      if (hit) {
        const buf = new Uint8Array(await hit.arrayBuffer());
        if (buf.byteLength > 1_000_000) {
          emitStatus({
            stage: 'initializing',
            provider: activeProvider,
            progressPct: 100,
            loadedBytes: buf.byteLength,
            totalBytes: buf.byteLength,
            message: `Loaded cached LaMa model (${(buf.byteLength / (1024 * 1024)).toFixed(1)} MB)`,
          });
          return buf;
        }
      }
    } catch {
      // CacheStorage may be blocked in private/sandbox contexts; continue to fetch
    }
  }

  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`Failed to fetch AI inpainting model (${resp.status} ${resp.statusText}).`);
  }

  const totalBytes = Number(resp.headers.get('content-length') || 0);
  if (!resp.body) {
    const ab = await resp.arrayBuffer();
    return new Uint8Array(ab);
  }

  const reader = resp.body.getReader();
  const chunks: Uint8Array[] = [];
  let loadedBytes = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loadedBytes += value.byteLength;
      const pct = totalBytes > 0 ? Math.min(99, Math.round((loadedBytes / totalBytes) * 100)) : 50;
      emitStatus({
        stage: 'downloading',
        provider: activeProvider,
        progressPct: pct,
        loadedBytes,
        totalBytes,
        message: `Loading LaMa ONNX weights: ${(loadedBytes / (1024 * 1024)).toFixed(1)} MB${
          totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(1)} MB` : ''
        }`,
      });
    }
  }

  const merged = new Uint8Array(loadedBytes);
  let pos = 0;
  for (const chunk of chunks) {
    merged.set(chunk, pos);
    pos += chunk.byteLength;
  }

  if (typeof caches !== 'undefined' && merged.byteLength > 1_000_000) {
    try {
      const cache = await caches.open(CACHE_NAME);
      await cache.put(
        url,
        new Response(merged, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Length': String(merged.byteLength),
          },
        })
      );
    } catch {
      // Ignore quota errors cleanly
    }
  }

  return merged;
}

async function ensureSession(modelUrl: string): Promise<{
  session: ort.InferenceSession;
  provider: AiExecutionProvider;
}> {
  if (cachedSession && cachedModelUrl === modelUrl) {
    return { session: cachedSession, provider: activeProvider };
  }
  if (sessionPromise && sessionPromiseUrl === modelUrl) {
    return sessionPromise;
  }

  sessionPromiseUrl = modelUrl;
  sessionPromise = (async () => {
    ort.env.wasm.wasmPaths = '/ort/';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.logLevel = 'error';

    const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
    let gpuAvailable = false;
    if (hasWebGPU) {
      try {
        const adapter = await Promise.race([
          navigator.gpu.requestAdapter(),
          new Promise<null>((r) => setTimeout(() => r(null), 2500)),
        ]);
        gpuAvailable = Boolean(adapter);
      } catch {
        gpuAvailable = false;
      }
    }

    activeProvider = gpuAvailable ? 'webgpu' : 'wasm';
    const modelBytes = await fetchModelWithProgress(modelUrl);

    emitStatus({
      stage: 'initializing',
      provider: activeProvider,
      progressPct: 100,
      loadedBytes: modelBytes.byteLength,
      totalBytes: modelBytes.byteLength,
      message: gpuAvailable
        ? 'Compiling LaMa ONNX neural shaders on WebGPU...'
        : 'Initializing LaMa ONNX runtime on WebAssembly CPU fallback...',
    });

    if (gpuAvailable) {
      try {
        cachedSession = await ort.InferenceSession.create(modelBytes, {
          executionProviders: ['webgpu'],
          logSeverityLevel: 3,
        });
        cachedModelUrl = modelUrl;
        activeProvider = 'webgpu';
        emitStatus({
          stage: 'ready',
          provider: 'webgpu',
          progressPct: 100,
          loadedBytes: modelBytes.byteLength,
          totalBytes: modelBytes.byteLength,
          message: 'LaMa AI Engine active (WebGPU GPU acceleration)',
        });
        return { session: cachedSession, provider: 'webgpu' as const };
      } catch {
        // Fall through cleanly to WASM CPU fallback
      }
    }

    cachedSession = await ort.InferenceSession.create(modelBytes, {
      executionProviders: ['wasm'],
      logSeverityLevel: 3,
    });
    cachedModelUrl = modelUrl;
    activeProvider = 'wasm';
    emitStatus({
      stage: 'ready',
      provider: 'wasm',
      progressPct: 100,
      loadedBytes: modelBytes.byteLength,
      totalBytes: modelBytes.byteLength,
      message: 'LaMa AI Engine active (WebAssembly CPU fallback)',
    });
    return { session: cachedSession, provider: 'wasm' as const };
  })();

  try {
    return await sessionPromise;
  } catch (err) {
    sessionPromise = null;
    sessionPromiseUrl = null;
    throw err;
  }
}

function runNativeOrScaledTensorPrep(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  patchW: number,
  patchH: number
): {
  imgChw: Float32Array;
  maskChw: Float32Array;
  scaled: boolean;
  offX: number;
  offY: number;
} {
  const S = LAMA_SIZE;
  const imgChw = new Float32Array(3 * S * S);
  const maskChw = new Float32Array(S * S);

  if (patchW <= S && patchH <= S) {
    // Native 1:1 pixel mapping centered in 512x512 with clean border edge clamping
    // (never reflection-pad across the watermark interior or FFT layers see ghost copies)
    const offX = Math.floor((S - patchW) / 2);
    const offY = Math.floor((S - patchH) / 2);
    for (let y = 0; y < S; y++) {
      const sy = clampEdgeIndex(y - offY, patchH);
      for (let x = 0; x < S; x++) {
        const sx = clampEdgeIndex(x - offX, patchW);
        const sIdx = (sy * patchW + sx) * 4;
        const o = y * S + x;
        const mVal = mask[sy * patchW + sx] > 0 ? 1.0 : 0.0;
        maskChw[o] = mVal;
        // Official LaMa input contract: image * (1 - mask) so neural FFC layers receive zero watermark signal
        if (mVal > 0) {
          imgChw[o] = 0;
          imgChw[S * S + o] = 0;
          imgChw[2 * S * S + o] = 0;
        } else {
          imgChw[o] = rgba[sIdx] / 255;
          imgChw[S * S + o] = rgba[sIdx + 1] / 255;
          imgChw[2 * S * S + o] = rgba[sIdx + 2] / 255;
        }
      }
    }
    return { imgChw, maskChw, scaled: false, offX, offY };
  }

  // Context patch larger than 512x512: bilinear resample into 512x512 preserving full surrounding structure
  for (let y = 0; y < S; y++) {
    const sy = (y * (patchH - 1)) / (S - 1);
    const y0 = Math.floor(sy);
    const y1 = Math.min(patchH - 1, y0 + 1);
    const ty = sy - y0;
    for (let x = 0; x < S; x++) {
      const sx = (x * (patchW - 1)) / (S - 1);
      const x0 = Math.floor(sx);
      const x1 = Math.min(patchW - 1, x0 + 1);
      const tx = sx - x0;
      const o = y * S + x;
      const mHit =
        mask[Math.round(sy) * patchW + Math.round(sx)] > 0 ||
        mask[y0 * patchW + x0] > 0 ||
        mask[y1 * patchW + x1] > 0;
      maskChw[o] = mHit ? 1.0 : 0.0;
      if (mHit) {
        imgChw[o] = 0;
        imgChw[S * S + o] = 0;
        imgChw[2 * S * S + o] = 0;
      } else {
        for (let c = 0; c < 3; c++) {
          const v00 = rgba[(y0 * patchW + x0) * 4 + c];
          const v10 = rgba[(y0 * patchW + x1) * 4 + c];
          const v01 = rgba[(y1 * patchW + x0) * 4 + c];
          const v11 = rgba[(y1 * patchW + x1) * 4 + c];
          const val = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
          imgChw[c * S * S + o] = val / 255;
        }
      }
    }
  }
  return { imgChw, maskChw, scaled: true, offX: 0, offY: 0 };
}

async function handleInboundMessage(msg: InpaintWorkerInbound): Promise<void> {
  if (msg.type === 'init') {
    try {
      await ensureSession(msg.modelUrl);
    } catch (err) {
      self.postMessage({
        type: 'error',
        message: err instanceof Error ? err.message : 'Failed to initialize AI inpainting session.',
      } satisfies InpaintWorkerOutbound);
    }
    return;
  }

  if (msg.type === 'run') {
    try {
      const { session, provider } = await ensureSession(msg.modelUrl);
      const S = LAMA_SIZE;
      emitStatus({
        stage: 'running',
        provider,
        progressPct: 100,
        loadedBytes: 0,
        totalBytes: 0,
        message: `Running LaMa neural structure inpainting (${provider.toUpperCase()})...`,
      });

      const patchRgba = new Uint8ClampedArray(msg.rgbaBuffer);
      const patchMask = new Uint8Array(msg.maskBuffer);
      const { imgChw, maskChw, scaled, offX, offY } = runNativeOrScaledTensorPrep(
        patchRgba,
        patchMask,
        msg.patchWidth,
        msg.patchHeight
      );

      const feeds: Record<string, ort.Tensor> = {
        [session.inputNames[0]]: new ort.Tensor('float32', imgChw, [1, 3, S, S]),
        [session.inputNames[1]]: new ort.Tensor('float32', maskChw, [1, 1, S, S]),
      };

      const tStart = performance.now();
      const outputs = await session.run(feeds);
      const inferenceTimeMs = Math.round(performance.now() - tStart);
      const outTensor = outputs[session.outputNames[0]];
      const outData = outTensor.data as Float32Array;

      let maxSample = 0;
      const sampleEnd = Math.min(outData.length, 4096);
      for (let i = 0; i < sampleEnd; i++) {
        if (outData[i] > maxSample) maxSample = outData[i];
      }
      const scale = maxSample <= 2.0 ? 255 : 1;

      const outRgba = new Uint8ClampedArray(patchRgba);
      if (!scaled) {
        for (let y = 0; y < msg.patchHeight; y++) {
          for (let x = 0; x < msg.patchWidth; x++) {
            const pIdx = y * msg.patchWidth + x;
            if (!patchMask[pIdx]) continue;
            const o = (y + offY) * S + (x + offX);
            const d = pIdx * 4;
            outRgba[d] = Math.max(0, Math.min(255, Math.round(outData[o] * scale)));
            outRgba[d + 1] = Math.max(0, Math.min(255, Math.round(outData[S * S + o] * scale)));
            outRgba[d + 2] = Math.max(0, Math.min(255, Math.round(outData[2 * S * S + o] * scale)));
            outRgba[d + 3] = 255;
          }
        }
      } else {
        for (let y = 0; y < msg.patchHeight; y++) {
          const sy = (y * (S - 1)) / Math.max(1, msg.patchHeight - 1);
          const y0 = Math.floor(sy);
          const y1 = Math.min(S - 1, y0 + 1);
          const ty = sy - y0;
          for (let x = 0; x < msg.patchWidth; x++) {
            const pIdx = y * msg.patchWidth + x;
            if (!patchMask[pIdx]) continue;
            const sx = (x * (S - 1)) / Math.max(1, msg.patchWidth - 1);
            const x0 = Math.floor(sx);
            const x1 = Math.min(S - 1, x0 + 1);
            const tx = sx - x0;
            const d = pIdx * 4;
            for (let c = 0; c < 3; c++) {
              const base = c * S * S;
              const v00 = outData[base + y0 * S + x0];
              const v10 = outData[base + y0 * S + x1];
              const v01 = outData[base + y1 * S + x0];
              const v11 = outData[base + y1 * S + x1];
              const val = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
              outRgba[d + c] = Math.max(0, Math.min(255, Math.round(val * scale)));
            }
            outRgba[d + 3] = 255;
          }
        }
      }

      emitStatus({
        stage: 'ready',
        provider,
        progressPct: 100,
        loadedBytes: 0,
        totalBytes: 0,
        message: `Completed via LaMa (${provider.toUpperCase()}) in ${inferenceTimeMs} ms`,
      });

      const outBuf = outRgba.buffer.slice(0);
      (self as unknown as { postMessage: (m: unknown, transfer?: Transferable[]) => void }).postMessage(
        {
          type: 'result',
          jobId: msg.jobId,
          rgbaBuffer: outBuf,
          provider,
          inferenceTimeMs,
        } satisfies InpaintWorkerOutbound,
        [outBuf]
      );
    } catch (err) {
      self.postMessage({
        type: 'error',
        jobId: msg.jobId,
        message: err instanceof Error ? err.message : 'LaMa inference failed.',
      } satisfies InpaintWorkerOutbound);
    }
  }
}

self.onmessage = (event: MessageEvent<InpaintWorkerInbound>) => {
  const msg = event.data;
  workerQueue = workerQueue
    .then(() => handleInboundMessage(msg))
    .catch(() => {
      // Queue errors are emitted inside handleInboundMessage
    });
};
