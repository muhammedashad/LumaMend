import {
  detectHardwareCapabilities,
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from './capabilities';
import {
  EXPORT_QUALITY_TIERS,
  decodeAnyImageFile,
  encodeEnhancedImage,
  extensionForMime,
  formatLabelForMime,
  lanczosResampleRgba,
  rgbaToObjectUrl,
  verifyAndMeasureImageBlob,
  type ConcreteImageMime,
  type EnhancedImageFormat,
  type ExportQualityTier,
} from './imageCodec';
import { compressRgbaImage, type CompressedImageResult } from './imageCompressorEngine';
import { runNeuralUpscaleOnRgba } from './imageUpscalerEngine';
import {
  resolveAspectPreservedVideoSize,
  type EnhancedVideoProgress,
  type EnhancedVideoSourceInfo,
  type VideoResolutionPreset,
} from './videoEnhancementShared';
import { runVideoUpscaleJob, type UpscaledVideoResult } from './videoUpscalerEngine';
import type { UpscaleWorkerProgress } from '@/workers/upscale.worker';
import { formatBytes } from '@/lib/utils';

export interface UpscaleCompressImageOptions {
  scaleFactor: 1 | 2 | 4;
  noiseReduction: number;
  artifactReduction: number;
  detailEnhancement: number;
  compressionFormat: EnhancedImageFormat | 'auto-smallest';
  compressionMode: 'quality' | 'target-size';
  qualityTier: ExportQualityTier;
  qualityValue: number;
  targetSizeValue: number;
  targetSizeUnit: 'KB' | 'MB';
  minAcceptableQuality: number;
}

export interface UpscaleCompressFormatCandidate {
  mimeType: ConcreteImageMime;
  label: string;
  sizeBytes: number;
  psnrDb: number;
  acceptable: boolean;
  selected: boolean;
}

export interface UpscaleCompressImageResult {
  kind: 'image';
  compressed: CompressedImageResult;
  originalUrl: string;
  upscaledWidth: number;
  upscaledHeight: number;
  provider: string;
  modelName: string;
  tileCount: number;
  formatComparison: UpscaleCompressFormatCandidate[];
  totalProcessingTimeMs: number;
}

export interface UpscaleCompressVideoOptions {
  scaleFactor: 1 | 2 | 4;
  resolutionPreset: VideoResolutionPreset;
  codecChoice: VideoEncoderChoice;
  qualityTier: ExportQualityTier;
  useNeuralPerFrame: boolean;
  temporalStrength: number;
  preserveAudioPassthrough: boolean;
}

export interface UpscaleCompressVideoResult {
  kind: 'video';
  result: UpscaledVideoResult;
  totalProcessingTimeMs: number;
}

export async function runUpscaleCompressImageWorkflow(
  file: File,
  options: UpscaleCompressImageOptions,
  caps?: HardwareCapabilityProfile,
  onProgress?: (stepLabel: string, pct: number, detail?: UpscaleWorkerProgress) => void
): Promise<UpscaleCompressImageResult> {
  const hw = caps ?? (await detectHardwareCapabilities());
  const startedAt = performance.now();

  onProgress?.('Decoding original image...', 5);
  const decoded = await decodeAnyImageFile(file);

  const feasibility = evaluateUpscaleFeasibility(
    'image',
    decoded.width,
    decoded.height,
    options.scaleFactor,
    hw
  );
  if (!feasibility.allowed) {
    URL.revokeObjectURL(decoded.originalUrl);
    throw new Error(feasibility.reason || 'Upscale dimensions exceed safe browser memory.');
  }

  onProgress?.(`Upscaling ${decoded.width}×${decoded.height} (${options.scaleFactor}×)...`, 15);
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
    onProgress: (p) => {
      onProgress?.(p.message, 15 + Math.round((p.progressPct / 100) * 50), p);
    },
  });

  const upW = decoded.width * options.scaleFactor;
  const upH = decoded.height * options.scaleFactor;
  const upscaledRgba =
    sr.width === upW && sr.height === upH
      ? sr.rgba
      : lanczosResampleRgba(sr.rgba, sr.width, sr.height, upW, upH);

  const warnings: string[] = [];
  if (feasibility.warning) warnings.push(feasibility.warning);

  // If "auto-smallest" is chosen (workflow example: WebP vs AVIF compare & pick smallest acceptable)
  if (options.compressionFormat === 'auto-smallest') {
    onProgress?.('Comparing WebP vs AVIF quality & file size...', 70);
    const qualityQ =
      options.qualityValue || EXPORT_QUALITY_TIERS[options.qualityTier].imageQuality;

    const webpRes = await compressRgbaImage(
      {
        rgba: upscaledRgba,
        width: upW,
        height: upH,
        sourceFile: file,
        rawMetadata: decoded.rawMetadata,
        hasAlpha: decoded.hasAlpha,
      },
      {
        format: 'image/webp',
        mode: options.compressionMode,
        qualityTier: options.qualityTier,
        qualityValue: qualityQ,
        targetSizeValue: options.targetSizeValue,
        targetSizeUnit: options.targetSizeUnit,
        minAcceptableQuality: options.minAcceptableQuality,
        resizeMode: 'original',
        maxDimensionPx: upW,
        scalePercent: 100,
      },
      (pct, msg) => onProgress?.(`WebP trial: ${msg}`, 70 + Math.round(pct * 0.12))
    );

    const avifRes = await compressRgbaImage(
      {
        rgba: upscaledRgba,
        width: upW,
        height: upH,
        sourceFile: file,
        rawMetadata: decoded.rawMetadata,
        hasAlpha: decoded.hasAlpha,
      },
      {
        format: 'image/avif',
        mode: options.compressionMode,
        qualityTier: options.qualityTier,
        qualityValue: qualityQ,
        targetSizeValue: options.targetSizeValue,
        targetSizeUnit: options.targetSizeUnit,
        minAcceptableQuality: options.minAcceptableQuality,
        resizeMode: 'original',
        maxDimensionPx: upW,
        scalePercent: 100,
      },
      (pct, msg) => onProgress?.(`AVIF trial: ${msg}`, 82 + Math.round(pct * 0.16))
    );

    // Measure PSNR of both against upscaledRgba (threshold >= 30 dB for acceptable visual quality)
    const minPsnr = 30.0;
    const webpAcceptable = webpRes.measuredPsnrDb >= minPsnr;
    const avifAcceptable = avifRes.measuredPsnrDb >= minPsnr;

    let winner: CompressedImageResult;
    let loser: CompressedImageResult;
    if (webpAcceptable && !avifAcceptable) {
      winner = webpRes;
      loser = avifRes;
    } else if (webpAcceptable && avifAcceptable) {
      winner = avifRes.outputSizeBytes <= webpRes.outputSizeBytes ? avifRes : webpRes;
      loser = winner === avifRes ? webpRes : avifRes;
    } else {
      // Neither met 30 dB -> pick higher quality to prevent blurry output
      winner = webpRes.measuredPsnrDb >= avifRes.measuredPsnrDb ? webpRes : avifRes;
      loser = winner === webpRes ? avifRes : webpRes;
    }

    URL.revokeObjectURL(loser.previewUrl);

    const ext = extensionForMime(winner.outputMimeType);
    const dotIdx = file.name.lastIndexOf('.');
    const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
    winner.outputFilename = `${base}_${options.scaleFactor}x_optimized.${ext}`;
    winner.originalWidth = decoded.width;
    winner.originalHeight = decoded.height;
    winner.originalSizeBytes = file.size;
    winner.savedBytes = file.size - winner.outputSizeBytes;
    winner.compressionRatioPercent = Number(
      (((file.size - winner.outputSizeBytes) / Math.max(1, file.size)) * 100).toFixed(1)
    );
    winner.warnings = [...warnings, ...winner.warnings];
    winner.processingTimeMs = Math.round(performance.now() - startedAt);

    const formatComparison: UpscaleCompressFormatCandidate[] = [
      {
        mimeType: 'image/webp',
        label: 'WebP',
        sizeBytes: webpRes.outputSizeBytes,
        psnrDb: webpRes.measuredPsnrDb,
        acceptable: webpAcceptable,
        selected: winner === webpRes,
      },
      {
        mimeType: 'image/avif',
        label: 'AVIF',
        sizeBytes: avifRes.outputSizeBytes,
        psnrDb: avifRes.measuredPsnrDb,
        acceptable: avifAcceptable,
        selected: winner === avifRes,
      },
    ];

    onProgress?.(
      `Selected ${formatLabelForMime(winner.outputMimeType)} (${formatBytes(winner.outputSizeBytes)})`,
      100
    );

    return {
      kind: 'image',
      compressed: winner,
      originalUrl: decoded.originalUrl,
      upscaledWidth: upW,
      upscaledHeight: upH,
      provider: sr.provider,
      modelName: sr.modelName,
      tileCount: sr.tileCount,
      formatComparison,
      totalProcessingTimeMs: Math.round(performance.now() - startedAt),
    };
  }

  onProgress?.(`Compressing upscaled ${upW}×${upH} image...`, 72);
  const compRes = await compressRgbaImage(
    {
      rgba: upscaledRgba,
      width: upW,
      height: upH,
      sourceFile: file,
      rawMetadata: decoded.rawMetadata,
      hasAlpha: decoded.hasAlpha,
    },
    {
      format: options.compressionFormat,
      mode: options.compressionMode,
      qualityTier: options.qualityTier,
      qualityValue:
        options.qualityValue || EXPORT_QUALITY_TIERS[options.qualityTier].imageQuality,
      targetSizeValue: options.targetSizeValue,
      targetSizeUnit: options.targetSizeUnit,
      minAcceptableQuality: options.minAcceptableQuality,
      resizeMode: 'original',
      maxDimensionPx: upW,
      scalePercent: 100,
    },
    (pct, label) => onProgress?.(label, 72 + Math.round(pct * 0.28))
  );

  const ext = extensionForMime(compRes.outputMimeType);
  const dotIdx = file.name.lastIndexOf('.');
  const base = dotIdx > 0 ? file.name.slice(0, dotIdx) : file.name;
  compRes.outputFilename = `${base}_${options.scaleFactor}x_optimized.${ext}`;
  compRes.originalWidth = decoded.width;
  compRes.originalHeight = decoded.height;
  compRes.originalSizeBytes = file.size;
  compRes.savedBytes = file.size - compRes.outputSizeBytes;
  compRes.compressionRatioPercent = Number(
    (((file.size - compRes.outputSizeBytes) / Math.max(1, file.size)) * 100).toFixed(1)
  );
  compRes.warnings = [...warnings, ...compRes.warnings];
  compRes.processingTimeMs = Math.round(performance.now() - startedAt);

  return {
    kind: 'image',
    compressed: compRes,
    originalUrl: decoded.originalUrl,
    upscaledWidth: upW,
    upscaledHeight: upH,
    provider: sr.provider,
    modelName: sr.modelName,
    tileCount: sr.tileCount,
    formatComparison: [
      {
        mimeType: compRes.outputMimeType,
        label: formatLabelForMime(compRes.outputMimeType),
        sizeBytes: compRes.outputSizeBytes,
        psnrDb: compRes.measuredPsnrDb,
        acceptable: compRes.measuredPsnrDb >= 28,
        selected: true,
      },
    ],
    totalProcessingTimeMs: Math.round(performance.now() - startedAt),
  };
}

export async function runUpscaleCompressVideoWorkflow(
  file: File,
  metadata: EnhancedVideoSourceInfo,
  options: UpscaleCompressVideoOptions,
  caps?: HardwareCapabilityProfile,
  callbacks: {
    onProgress?: (prog: EnhancedVideoProgress) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<UpscaleCompressVideoResult> {
  const startedAt = performance.now();
  const dims =
    options.resolutionPreset === 'original' ||
    options.resolutionPreset === '2x' ||
    options.resolutionPreset === '4x'
      ? resolveAspectPreservedVideoSize(
          metadata.width,
          metadata.height,
          options.scaleFactor === 1 ? 'original' : options.scaleFactor === 2 ? '2x' : '4x'
        )
      : resolveAspectPreservedVideoSize(metadata.width, metadata.height, options.resolutionPreset);

  const effectiveScale: 1 | 2 | 4 =
    dims.width / metadata.width >= 3.2 ? 4 : dims.width / metadata.width >= 1.5 ? 2 : 1;

  const result = await runVideoUpscaleJob(
    file,
    metadata,
    {
      scaleFactor: effectiveScale,
      resolutionPreset: options.resolutionPreset,
      codecChoice: options.codecChoice,
      qualityTier: options.qualityTier,
      useNeuralPerFrame: options.useNeuralPerFrame,
      temporalStrength: options.temporalStrength,
      preserveSourceFps: true,
      preserveAudioPassthrough: options.preserveAudioPassthrough,
    },
    caps,
    callbacks
  );

  const extDot = result.outputFilename.lastIndexOf('.');
  if (extDot > 0) {
    result.outputFilename =
      result.outputFilename.slice(0, extDot) +
      `_compressed` +
      result.outputFilename.slice(extDot);
  }

  return {
    kind: 'video',
    result,
    totalProcessingTimeMs: Math.round(performance.now() - startedAt),
  };
}

export { encodeEnhancedImage, verifyAndMeasureImageBlob, rgbaToObjectUrl };
