import {
  detectHardwareCapabilities,
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
} from './capabilities';
import {
  EXPORT_QUALITY_TIERS,
  decodeAnyImageFile,
  encodeEnhancedImage,
  estimateCompressedImageBytes,
  extensionForMime,
  formatLabelForMime,
  lanczosResampleRgba,
  resolveConcreteImageMime,
  rgbaToObjectUrl,
  verifyAndMeasureImageBlob,
  type ConcreteImageMime,
  type DecodedEnhancedImage,
  type EnhancedImageFormat,
  type ExportQualityTier,
} from './imageCodec';
import type {
  UpscaleExecutionProvider,
  UpscaleModelKey,
  UpscaleWorkerInbound,
  UpscaleWorkerOutbound,
  UpscaleWorkerProgress,
} from '@/workers/upscale.worker';

export const MODEL_URLS: Record<UpscaleModelKey, string> = {
  'span-2x': import.meta.env.VITE_SPAN_MODEL_URL || '/models/span_x2_ch48.onnx',
  'realesr-4x': import.meta.env.VITE_REALESR_MODEL_URL || '/models/realesr-general-x4v3.onnx',
};

export interface ImageUpscaleOptions {
  scaleFactor: 1 | 2 | 4;
  noiseReduction: number; // 0..100
  artifactReduction: number; // 0..100
  detailEnhancement: number; // 0..100
  exportFormat: EnhancedImageFormat;
  qualityTier: ExportQualityTier;
  /** Optional custom exact scale (e.g. fitting 2400x1600 -> still preserves exact aspect ratio) */
  preserveAspectRatio: boolean;
}

export interface UpscaledImageResult {
  originalFilename: string;
  outputFilename: string;
  blob: Blob;
  previewUrl: string;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  originalSizeBytes: number;
  outputSizeBytes: number;
  outputMimeType: ConcreteImageMime;
  outputFormatLabel: string;
  isLossless: boolean;
  transparencyPreserved: boolean;
  provider: UpscaleExecutionProvider;
  modelName: string;
  tileCount: number;
  tileSize: number;
  processingTimeMs: number;
  aspectRatioPreserved: boolean;
  warnings: string[];
  upscaledRgba: Uint8ClampedArray;
}

let upscaleWorker: Worker | null = null;
let upscaleJobCounter = 1;
const pendingUpscaleJobs = new Map<
  number,
  {
    resolve: (res: {
      width: number;
      height: number;
      rgba: Uint8ClampedArray;
      provider: UpscaleExecutionProvider;
      inferenceTimeMs: number;
      tileCount: number;
      tileSize: number;
    }) => void;
    reject: (err: Error) => void;
  }
>();
const progressListeners = new Set<(progress: UpscaleWorkerProgress) => void>();

export function subscribeUpscaleProgress(
  cb: (progress: UpscaleWorkerProgress) => void
): () => void {
  progressListeners.add(cb);
  return () => {
    progressListeners.delete(cb);
  };
}

function getUpscaleWorker(): Worker {
  if (upscaleWorker) return upscaleWorker;
  const worker = new Worker(new URL('../workers/upscale.worker.ts', import.meta.url), {
    type: 'module',
  });
  worker.onmessage = (ev: MessageEvent<UpscaleWorkerOutbound>) => {
    const msg = ev.data;
    if (msg.type === 'status') {
      for (const listener of progressListeners) listener(msg.status);
    } else if (msg.type === 'result') {
      const pending = pendingUpscaleJobs.get(msg.jobId);
      if (pending) {
        pendingUpscaleJobs.delete(msg.jobId);
        pending.resolve({
          width: msg.width,
          height: msg.height,
          rgba: new Uint8ClampedArray(msg.rgbaBuffer),
          provider: msg.provider,
          inferenceTimeMs: msg.inferenceTimeMs,
          tileCount: msg.tileCount,
          tileSize: msg.tileSize,
        });
      }
    } else if (msg.type === 'error') {
      if (msg.jobId !== undefined) {
        const pending = pendingUpscaleJobs.get(msg.jobId);
        if (pending) {
          pendingUpscaleJobs.delete(msg.jobId);
          pending.reject(new Error(msg.message));
        }
      }
    }
  };
  worker.onerror = (err) => {
    for (const [, p] of pendingUpscaleJobs) {
      p.reject(new Error(err.message || 'AI upscaling worker crashed.'));
    }
    pendingUpscaleJobs.clear();
    upscaleWorker = null;
  };
  upscaleWorker = worker;
  return worker;
}

export function buildUpscaledFilename(
  originalName: string,
  scale: 1 | 2 | 4,
  ext: string
): string {
  const dotIdx = originalName.lastIndexOf('.');
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  const suffix = scale === 1 ? '_enhanced' : `_${scale}x_upscaled`;
  return `${base}${suffix}.${ext.replace(/^\./, '')}`;
}

export function estimateUpscaledOutputSize(
  decoded: DecodedEnhancedImage,
  options: ImageUpscaleOptions
): string {
  const targetW = decoded.width * options.scaleFactor;
  const targetH = decoded.height * options.scaleFactor;
  const targetMime = resolveConcreteImageMime(options.exportFormat, decoded.file);
  const tierSpec = EXPORT_QUALITY_TIERS[options.qualityTier];
  return estimateCompressedImageBytes(
    targetW,
    targetH,
    targetMime,
    tierSpec.imageQuality,
    decoded.hasAlpha
  );
}

/**
 * Core raw RGBA neural super-resolution pass shared by AI Image Upscaler,
 * AI Video Upscaler frames, and Upscale + Compress workflows.
 */
export async function runNeuralUpscaleOnRgba(params: {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  scaleFactor: 1 | 2 | 4;
  hasAlpha: boolean;
  noiseReduction?: number;
  artifactReduction?: number;
  detailEnhancement?: number;
  lowMemoryMode?: boolean;
  quietProgress?: boolean;
  onProgress?: (p: UpscaleWorkerProgress) => void;
}): Promise<{
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  provider: UpscaleExecutionProvider;
  modelName: string;
  inferenceTimeMs: number;
  tileCount: number;
  tileSize: number;
}> {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') {
    throw new Error('Browser Web Worker / WebAssembly runtime is unavailable for ONNX super-resolution.');
  }

  const modelKey: UpscaleModelKey = params.scaleFactor === 4 ? 'realesr-4x' : 'span-2x';
  const modelName =
    modelKey === 'realesr-4x'
      ? 'Real-ESRGAN General 4× v3 (BSD-3-Clause)'
      : 'SPAN 2× Super-Resolution (Apache-2.0)';

  const worker = getUpscaleWorker();
  const jobId = upscaleJobCounter++;
  const copy = new Uint8ClampedArray(params.rgba);

  const unsub = params.onProgress
    ? subscribeUpscaleProgress((prog) => {
        if (prog.jobId === undefined || prog.jobId === jobId) {
          params.onProgress?.(prog);
        }
      })
    : undefined;

  try {
    const out = await new Promise<{
      width: number;
      height: number;
      rgba: Uint8ClampedArray;
      provider: UpscaleExecutionProvider;
      inferenceTimeMs: number;
      tileCount: number;
      tileSize: number;
    }>((resolve, reject) => {
      pendingUpscaleJobs.set(jobId, { resolve, reject });
      worker.postMessage(
        {
          type: 'upscale',
          jobId,
          modelKey,
          modelUrl: MODEL_URLS[modelKey],
          scaleFactor: params.scaleFactor,
          width: params.width,
          height: params.height,
          rgbaBuffer: copy.buffer,
          hasAlpha: params.hasAlpha,
          noiseReduction: params.noiseReduction ?? 25,
          artifactReduction: params.artifactReduction ?? 35,
          detailEnhancement: params.detailEnhancement ?? 30,
          lowMemoryMode: Boolean(params.lowMemoryMode),
          quietProgress: Boolean(params.quietProgress),
        } satisfies UpscaleWorkerInbound,
        [copy.buffer]
      );
    });

    return {
      ...out,
      modelName,
    };
  } finally {
    unsub?.();
  }
}

export async function upscaleDecodedImage(
  decoded: DecodedEnhancedImage,
  options: ImageUpscaleOptions,
  caps?: HardwareCapabilityProfile,
  onProgress?: (p: UpscaleWorkerProgress) => void
): Promise<UpscaledImageResult> {
  const hw = caps ?? (await detectHardwareCapabilities());
  const feasibility = evaluateUpscaleFeasibility(
    'image',
    decoded.width,
    decoded.height,
    options.scaleFactor,
    hw
  );
  if (!feasibility.allowed) {
    throw new Error(feasibility.reason || 'Selected image upscale resolution exceeds browser limits.');
  }

  const startedAt = performance.now();
  const warnings: string[] = [];
  if (feasibility.warning) warnings.push(feasibility.warning);

  const sr = await runNeuralUpscaleOnRgba({
    rgba: decoded.rgba,
    width: decoded.width,
    height: decoded.height,
    scaleFactor: options.scaleFactor,
    hasAlpha: decoded.hasAlpha,
    noiseReduction: options.noiseReduction,
    artifactReduction: options.artifactReduction,
    detailEnhancement: options.detailEnhancement,
    lowMemoryMode: hw.isLowMemoryDevice,
    onProgress,
  });

  // Safety guarantee: enforce exact target scale dimensions & aspect ratio
  const expectedW = decoded.width * options.scaleFactor;
  const expectedH = decoded.height * options.scaleFactor;
  const finalRgba =
    sr.width === expectedW && sr.height === expectedH
      ? sr.rgba
      : lanczosResampleRgba(sr.rgba, sr.width, sr.height, expectedW, expectedH);

  const concreteMime = resolveConcreteImageMime(options.exportFormat, decoded.file);
  if (decoded.hasAlpha && concreteMime === 'image/jpeg') {
    warnings.push(
      'Source image has transparency. JPEG does not support alpha channels, so transparent areas were composited onto white. Choose PNG, WebP, or AVIF to keep transparency.'
    );
  }

  const tierSpec = EXPORT_QUALITY_TIERS[options.qualityTier];
  const encoded = await encodeEnhancedImage({
    rgba: finalRgba,
    width: expectedW,
    height: expectedH,
    format: concreteMime,
    quality100: tierSpec.imageQuality,
    rawMetadata: decoded.rawMetadata,
  });

  const verified = await verifyAndMeasureImageBlob(
    encoded.blob,
    encoded.mimeType,
    expectedW,
    expectedH,
    finalRgba
  );

  const previewUrl = await rgbaToObjectUrl(finalRgba, expectedW, expectedH);
  const outputFilename = buildUpscaledFilename(
    decoded.filename,
    options.scaleFactor,
    extensionForMime(encoded.mimeType)
  );

  return {
    originalFilename: decoded.filename,
    outputFilename,
    blob: encoded.blob,
    previewUrl,
    originalWidth: decoded.width,
    originalHeight: decoded.height,
    outputWidth: verified.verifiedWidth,
    outputHeight: verified.verifiedHeight,
    originalSizeBytes: decoded.file.size,
    outputSizeBytes: encoded.blob.size,
    outputMimeType: encoded.mimeType,
    outputFormatLabel: formatLabelForMime(encoded.mimeType),
    isLossless: encoded.isLossless,
    transparencyPreserved: decoded.hasAlpha ? encoded.transparencyPreserved : true,
    provider: sr.provider,
    modelName: sr.modelName,
    tileCount: sr.tileCount,
    tileSize: sr.tileSize,
    processingTimeMs: Math.round(performance.now() - startedAt),
    aspectRatioPreserved: verified.aspectRatioPreserved,
    warnings,
    upscaledRgba: finalRgba,
  };
}

export async function upscaleImageFile(
  file: File,
  options: ImageUpscaleOptions,
  caps?: HardwareCapabilityProfile,
  onProgress?: (p: UpscaleWorkerProgress) => void
): Promise<UpscaledImageResult> {
  const decoded = await decodeAnyImageFile(file);
  try {
    return await upscaleDecodedImage(decoded, options, caps, onProgress);
  } finally {
    URL.revokeObjectURL(decoded.originalUrl);
  }
}
