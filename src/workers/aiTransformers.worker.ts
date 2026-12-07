type TfModule = typeof import('@huggingface/transformers');

export type TfExecutionProvider = 'webgpu' | 'wasm';

export type AiTransformersTaskRequest =
  | {
      type: 'bg-remove';
      jobId: number;
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      modelId: 'Xenova/modnet' | 'onnx-community/BiRefNet_lite-ONNX';
      forceCpu?: boolean;
    }
  | {
      type: 'depth';
      jobId: number;
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      palette: 'inferno' | 'grayscale';
      forceCpu?: boolean;
    }
  | {
      type: 'segment';
      jobId: number;
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      forceCpu?: boolean;
    }
  | {
      type: 'asr';
      jobId: number;
      pcm16kBuffer: ArrayBuffer;
      forceCpu?: boolean;
    };

export interface WhisperChunk {
  timestamp: [number, number | null];
  text: string;
}

export interface AiSegmentSummary {
  id: number;
  label: string;
  score: number;
  areaPct: number;
  color: [number, number, number];
}

export type AiTransformersWorkerOutbound =
  | {
      type: 'progress';
      jobId: number;
      stage: 'downloading' | 'initializing' | 'running';
      progressPct: number;
      message: string;
    }
  | {
      type: 'bg-remove-result';
      jobId: number;
      rgbaBuffer: ArrayBuffer;
      alphaMaskBuffer: ArrayBuffer;
      width: number;
      height: number;
      provider: TfExecutionProvider;
      inferenceTimeMs: number;
    }
  | {
      type: 'depth-result';
      jobId: number;
      rgbaBuffer: ArrayBuffer;
      width: number;
      height: number;
      provider: TfExecutionProvider;
      inferenceTimeMs: number;
    }
  | {
      type: 'segment-result';
      jobId: number;
      overlayRgbaBuffer: ArrayBuffer;
      segments: AiSegmentSummary[];
      width: number;
      height: number;
      provider: TfExecutionProvider;
      inferenceTimeMs: number;
    }
  | {
      type: 'asr-result';
      jobId: number;
      text: string;
      chunks: WhisperChunk[];
      provider: TfExecutionProvider;
      inferenceTimeMs: number;
    }
  | { type: 'error'; jobId: number; message: string };

let tfPromise: Promise<TfModule> | null = null;
const pipelineCache = new Map<string, Promise<{ pipe: unknown; provider: TfExecutionProvider }>>();
let serialQueue: Promise<void> = Promise.resolve();

async function getTf(): Promise<TfModule> {
  if (!tfPromise) {
    tfPromise = import('@huggingface/transformers').then((mod) => {
      mod.env.allowLocalModels = false;
      mod.env.allowRemoteModels = true;
      mod.env.useBrowserCache = true;
      return mod;
    });
  }
  return tfPromise;
}

async function detectWebGpuAvailable(): Promise<boolean> {
  const nav = self.navigator as Navigator & { gpu?: { requestAdapter?: () => Promise<unknown | null> } };
  if (!nav?.gpu?.requestAdapter) return false;
  try {
    const adapter = await Promise.race([
      nav.gpu.requestAdapter(),
      new Promise<null>((r) => setTimeout(() => r(null), 4000)),
    ]);
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function getOrCreatePipeline(
  jobId: number,
  task: 'background-removal' | 'depth-estimation' | 'image-segmentation' | 'automatic-speech-recognition',
  modelId: string,
  revision: string,
  preferredDtype: 'q8' | 'fp16' | 'fp32',
  forceCpu = false
): Promise<{ pipe: unknown; provider: TfExecutionProvider }> {
  const canGpu = !forceCpu && (await detectWebGpuAvailable());
  const providerOrder: TfExecutionProvider[] = canGpu ? ['webgpu', 'wasm'] : ['wasm'];
  const tf = await getTf();

  for (const device of providerOrder) {
    const cacheKey = `${task}|${modelId}|${device}|${preferredDtype}`;
    const existing = pipelineCache.get(cacheKey);
    if (existing) return existing;

    const loadPromise = (async () => {
      const progress_callback = (info: {
        status?: string;
        file?: string;
        progress?: number;
      }) => {
        if (info.status === 'progress' && typeof info.progress === 'number') {
          self.postMessage({
            type: 'progress',
            jobId,
            stage: 'downloading',
            progressPct: Math.min(85, Math.max(5, Math.round(info.progress * 0.85))),
            message: `Downloading ${modelId} (${info.file ?? 'weights'}): ${Math.round(info.progress)}%`,
          } satisfies AiTransformersWorkerOutbound);
        } else if (info.status === 'initiate') {
          self.postMessage({
            type: 'progress',
            jobId,
            stage: 'initializing',
            progressPct: 10,
            message: `Fetching ${modelId} on demand (${device.toUpperCase()})...`,
          } satisfies AiTransformersWorkerOutbound);
        }
      };

      try {
        const pipe = await (tf.pipeline as (
          t: string,
          m: string,
          o: Record<string, unknown>
        ) => Promise<unknown>)(task, modelId, {
          device,
          dtype: device === 'webgpu' && preferredDtype === 'q8' ? 'fp16' : preferredDtype,
          revision,
          progress_callback,
        });
        return { pipe, provider: device };
      } catch (err) {
        if (device === 'webgpu') {
          pipelineCache.delete(cacheKey);
          throw err;
        }
        // Fallback once to default dtype on wasm
        const pipe = await (tf.pipeline as (
          t: string,
          m: string,
          o: Record<string, unknown>
        ) => Promise<unknown>)(task, modelId, {
          device: 'wasm',
          revision,
          progress_callback,
        });
        return { pipe, provider: 'wasm' as TfExecutionProvider };
      }
    })();

    pipelineCache.set(cacheKey, loadPromise);
    try {
      return await loadPromise;
    } catch {
      pipelineCache.delete(cacheKey);
      // Try next provider (wasm)
    }
  }

  throw new Error(`Failed to initialize "${modelId}" locally on WebGPU or WASM CPU.`);
}

// Perceptually spaced Inferno colormap stops (black -> indigo -> magenta -> orange -> pale yellow)
function sampleInferno(t01: number): [number, number, number] {
  const stops: Array<[number, number, number]> = [
    [0, 0, 4],
    [40, 11, 84],
    [101, 21, 110],
    [159, 42, 99],
    [212, 72, 66],
    [245, 125, 21],
    [250, 194, 40],
    [252, 255, 164],
  ];
  const t = Math.max(0, Math.min(1, t01)) * (stops.length - 1);
  const i0 = Math.floor(t);
  const i1 = Math.min(stops.length - 1, i0 + 1);
  const f = t - i0;
  return [
    Math.round(stops[i0][0] * (1 - f) + stops[i1][0] * f),
    Math.round(stops[i0][1] * (1 - f) + stops[i1][1] * f),
    Math.round(stops[i0][2] * (1 - f) + stops[i1][2] * f),
  ];
}

const SEG_PALETTE: Array<[number, number, number]> = [
  [139, 92, 246],
  [56, 189, 248],
  [52, 211, 153],
  [251, 146, 60],
  [244, 114, 182],
  [250, 204, 21],
  [99, 102, 241],
  [34, 211, 238],
];

async function handleRequest(req: AiTransformersTaskRequest): Promise<void> {
  const tf = await getTf();
  const startedAt = performance.now();

  if (req.type === 'asr') {
    const pcm16k = new Float32Array(req.pcm16kBuffer);
    const { pipe, provider } = await getOrCreatePipeline(
      req.jobId,
      'automatic-speech-recognition',
      'Xenova/whisper-tiny.en',
      '79fb389fc764',
      'q8',
      req.forceCpu
    );

    self.postMessage({
      type: 'progress',
      jobId: req.jobId,
      stage: 'running',
      progressPct: 88,
      message: `Transcribing audio waveform via Whisper Tiny (${provider.toUpperCase()})...`,
    } satisfies AiTransformersWorkerOutbound);

    const out = (await (pipe as (
      audio: Float32Array,
      opts?: Record<string, unknown>
    ) => Promise<{ text: string; chunks?: WhisperChunk[] }>)(pcm16k, {
      chunk_length_s: 30,
      stride_length_s: 5,
      return_timestamps: true,
    }));

    self.postMessage({
      type: 'asr-result',
      jobId: req.jobId,
      text: (out.text || '').trim(),
      chunks: out.chunks ?? [],
      provider,
      inferenceTimeMs: Math.round(performance.now() - startedAt),
    } satisfies AiTransformersWorkerOutbound);
    return;
  }

  const rawRgba = new Uint8ClampedArray(req.rgbaBuffer);
  const inputImage = new tf.RawImage(rawRgba, req.width, req.height, 4);

  if (req.type === 'bg-remove') {
    const rev = req.modelId === 'Xenova/modnet' ? 'fa2fa546052f' : 'de15b22ba131';
    const dtype = req.modelId === 'Xenova/modnet' ? 'q8' : 'fp16';
    const { pipe, provider } = await getOrCreatePipeline(
      req.jobId,
      'background-removal',
      req.modelId,
      rev,
      dtype,
      req.forceCpu
    );

    self.postMessage({
      type: 'progress',
      jobId: req.jobId,
      stage: 'running',
      progressPct: 90,
      message: `Computing neural alpha matte (${provider.toUpperCase()})...`,
    } satisfies AiTransformersWorkerOutbound);

    const out = (await (pipe as (img: unknown) => Promise<InstanceType<TfModule['RawImage']>>)(
      inputImage
    ));
    const finalImg = out.width !== req.width || out.height !== req.height
      ? await out.resize(req.width, req.height)
      : out;
    const rgbaOut = finalImg.rgba();
    const outBytes = new Uint8ClampedArray(req.width * req.height * 4);
    const alphaMask = new Uint8Array(req.width * req.height);
    for (let p = 0; p < req.width * req.height; p++) {
      const i = p * 4;
      const a = rgbaOut.data[i + 3];
      // Preserve crisp original RGB colors multiplied strictly by predicted foreground alpha
      outBytes[i] = rawRgba[i];
      outBytes[i + 1] = rawRgba[i + 1];
      outBytes[i + 2] = rawRgba[i + 2];
      outBytes[i + 3] = a;
      alphaMask[p] = a;
    }

    self.postMessage(
      {
        type: 'bg-remove-result',
        jobId: req.jobId,
        rgbaBuffer: outBytes.buffer,
        alphaMaskBuffer: alphaMask.buffer,
        width: req.width,
        height: req.height,
        provider,
        inferenceTimeMs: Math.round(performance.now() - startedAt),
      } satisfies AiTransformersWorkerOutbound,
      [outBytes.buffer, alphaMask.buffer]
    );
    return;
  }

  if (req.type === 'depth') {
    const { pipe, provider } = await getOrCreatePipeline(
      req.jobId,
      'depth-estimation',
      'onnx-community/depth-anything-v2-small',
      '4472b7362082',
      'q8',
      req.forceCpu
    );

    self.postMessage({
      type: 'progress',
      jobId: req.jobId,
      stage: 'running',
      progressPct: 90,
      message: `Estimating monocular depth map (${provider.toUpperCase()})...`,
    } satisfies AiTransformersWorkerOutbound);

    const result = (await (pipe as (img: unknown) => Promise<{ depth: InstanceType<TfModule['RawImage']> }>)(
      inputImage
    ));
    const dImg =
      result.depth.width !== req.width || result.depth.height !== req.height
        ? await result.depth.resize(req.width, req.height)
        : result.depth;

    const outBytes = new Uint8ClampedArray(req.width * req.height * 4);
    const ch = dImg.channels;
    for (let p = 0; p < req.width * req.height; p++) {
      const val = dImg.data[p * ch];
      const o = p * 4;
      if (req.palette === 'grayscale') {
        outBytes[o] = val;
        outBytes[o + 1] = val;
        outBytes[o + 2] = val;
      } else {
        const [r, g, b] = sampleInferno(val / 255);
        outBytes[o] = r;
        outBytes[o + 1] = g;
        outBytes[o + 2] = b;
      }
      outBytes[o + 3] = 255;
    }

    self.postMessage(
      {
        type: 'depth-result',
        jobId: req.jobId,
        rgbaBuffer: outBytes.buffer,
        width: req.width,
        height: req.height,
        provider,
        inferenceTimeMs: Math.round(performance.now() - startedAt),
      } satisfies AiTransformersWorkerOutbound,
      [outBytes.buffer]
    );
    return;
  }

  if (req.type === 'segment') {
    const { pipe, provider } = await getOrCreatePipeline(
      req.jobId,
      'image-segmentation',
      'Xenova/detr-resnet-50-panoptic',
      'ea24b2d4e0bf',
      'q8',
      req.forceCpu
    );

    self.postMessage({
      type: 'progress',
      jobId: req.jobId,
      stage: 'running',
      progressPct: 90,
      message: `Running panoptic segmentation (${provider.toUpperCase()})...`,
    } satisfies AiTransformersWorkerOutbound);

    const outputs = (await (pipe as (
      img: unknown,
      opts?: Record<string, unknown>
    ) => Promise<Array<{ label: string | null; score: number | null; mask: InstanceType<TfModule['RawImage']> }>>)(
      inputImage,
      { threshold: 0.45 }
    ));

    const overlay = new Uint8ClampedArray(rawRgba);
    const totalPixels = req.width * req.height;
    const segments: AiSegmentSummary[] = [];

    for (let s = 0; s < outputs.length; s++) {
      const item = outputs[s];
      const m =
        item.mask.width !== req.width || item.mask.height !== req.height
          ? await item.mask.resize(req.width, req.height)
          : item.mask;
      const color = SEG_PALETTE[s % SEG_PALETTE.length];
      let hits = 0;
      const ch = m.channels;
      for (let p = 0; p < totalPixels; p++) {
        if (m.data[p * ch] > 127) {
          hits++;
          const o = p * 4;
          overlay[o] = Math.round(overlay[o] * 0.48 + color[0] * 0.52);
          overlay[o + 1] = Math.round(overlay[o + 1] * 0.48 + color[1] * 0.52);
          overlay[o + 2] = Math.round(overlay[o + 2] * 0.48 + color[2] * 0.52);
        }
      }
      if (hits > 0) {
        segments.push({
          id: s + 1,
          label: item.label || `segment-${s + 1}`,
          score: Number(((item.score ?? 1) * 100).toFixed(1)),
          areaPct: Number(((hits / totalPixels) * 100).toFixed(1)),
          color,
        });
      }
    }

    self.postMessage(
      {
        type: 'segment-result',
        jobId: req.jobId,
        overlayRgbaBuffer: overlay.buffer,
        segments,
        width: req.width,
        height: req.height,
        provider,
        inferenceTimeMs: Math.round(performance.now() - startedAt),
      } satisfies AiTransformersWorkerOutbound,
      [overlay.buffer]
    );
  }
}

self.onmessage = (ev: MessageEvent<AiTransformersTaskRequest>) => {
  const req = ev.data;
  serialQueue = serialQueue.then(async () => {
    try {
      await handleRequest(req);
    } catch (err) {
      self.postMessage({
        type: 'error',
        jobId: req.jobId,
        message: err instanceof Error ? err.message : 'AI inference failed in browser worker.',
      } satisfies AiTransformersWorkerOutbound);
    }
  });
};
