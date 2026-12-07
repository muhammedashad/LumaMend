import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
} from 'mediabunny';
import {
  detectHardwareCapabilities,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from './capabilities';
import { validateExportedVideoContainer } from './exportValidation';
import type { ExportQualityTier } from './imageCodec';
import {
  buildEnhancedVideoPlan,
  resolveAspectPreservedVideoSize,
  type AudioHandlingMode,
  type EnhancedVideoProgress,
  type EnhancedVideoSourceInfo,
  type VideoEncodingPlan,
  type VideoResolutionPreset,
} from './videoEnhancementShared';
import { executeWorkerVideoJob } from './videoUpscalerEngine';
import { formatBytes } from '@/lib/utils';

export interface VideoCompressOptions {
  codecChoice: VideoEncoderChoice;
  rateMode: 'constant-quality' | 'target-size';
  qualityTier: ExportQualityTier;
  targetSizeValue: number;
  targetSizeUnit: 'KB' | 'MB';
  resolutionPreset: VideoResolutionPreset;
  preserveSourceFps: boolean;
  audioMode: AudioHandlingMode;
  audioBitrateKbps: 96 | 128 | 192;
}

export interface CompressedVideoResult {
  originalFilename: string;
  outputFilename: string;
  blob: Blob;
  url: string;
  afterPreviewImageUrl: string;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  originalFps: number;
  outputFps: number;
  originalDuration: number;
  outputDuration: number;
  originalSizeBytes: number;
  outputSizeBytes: number;
  estimatedOutputSizeBytes: number;
  savedBytes: number;
  compressionRatioPercent: number;
  outputCodecLabel: string;
  outputBitrateBps: number;
  hasAudioOriginal: boolean;
  hasAudioOutput: boolean;
  audioSummary: string;
  audioSyncDeltaSeconds: number | null;
  audioSynced: boolean;
  monotonicTimestamps: boolean;
  targetBytesRequested: number | null;
  targetAchieved: boolean;
  processingTimeMs: number;
  warnings: string[];
}

export function buildCompressedVideoFilename(originalName: string, ext: string): string {
  const dotIdx = originalName.lastIndexOf('.');
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  return `${base}_compressed.${ext.replace(/^\./, '')}`;
}

export async function runVideoCompressJob(
  file: File,
  metadata: EnhancedVideoSourceInfo,
  options: VideoCompressOptions,
  caps?: HardwareCapabilityProfile,
  callbacks: {
    onProgress?: (prog: EnhancedVideoProgress) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<CompressedVideoResult> {
  const hw = caps ?? (await detectHardwareCapabilities());
  const startedAt = performance.now();

  const resolvedDims = resolveAspectPreservedVideoSize(
    metadata.width,
    metadata.height,
    options.resolutionPreset
  );

  // Never silently upscale inside Compressor unless user explicitly selected an equal/smaller resolution preset
  const targetWidth =
    options.resolutionPreset === 'original' ||
    resolvedDims.width <= metadata.width
      ? resolvedDims.width
      : metadata.width;
  const targetHeight =
    options.resolutionPreset === 'original' ||
    resolvedDims.width <= metadata.width
      ? resolvedDims.height
      : metadata.height;

  const targetBytesRequested =
    options.rateMode === 'target-size'
      ? Math.max(
          32_768,
          Math.round(
            options.targetSizeValue * (options.targetSizeUnit === 'MB' ? 1024 * 1024 : 1024)
          )
        )
      : null;

  const plan = await buildEnhancedVideoPlan({
    meta: metadata,
    codecChoice: options.codecChoice,
    qualityTier: options.qualityTier,
    targetWidth,
    targetHeight,
    preserveSourceFps: options.preserveSourceFps,
    rateMode: options.rateMode,
    targetFileSizeBytes: targetBytesRequested ?? undefined,
    audioMode: options.audioMode,
    audioBitrateKbps: options.audioBitrateKbps,
    capabilities: hw,
  });

  const warnings: string[] = [...plan.notices];

  const runEncodePass = async (passPlan: VideoEncodingPlan) => {
    if (hw.hasWebWorkers) {
      return executeWorkerVideoJob(
        'compress',
        file,
        metadata,
        passPlan,
        undefined,
        callbacks
      );
    }
    return runMainThreadCompressFallback(file, metadata, passPlan, callbacks);
  };

  let encodeOut = await runEncodePass(plan);
  let blob = new Blob([encodeOut.buffer], { type: plan.outputMimeType });

  // Target-size corrective pass if WebCodecs VBR overshot by > 15% and clip <= 45s
  if (
    targetBytesRequested !== null &&
    blob.size > targetBytesRequested * 1.15 &&
    metadata.durationSeconds <= 45 &&
    plan.notices.length === 0
  ) {
    const scaleFactor = (targetBytesRequested / blob.size) * 0.92;
    const minFloor = Math.round(plan.targetWidth * plan.targetHeight * plan.targetFps * 0.02);
    const refinedBitrate = Math.max(minFloor, Math.round(plan.targetVideoBitrateBps * scaleFactor));
    if (refinedBitrate < plan.targetVideoBitrateBps * 0.92) {
      callbacks.onProgress?.({
        progress: 0.5,
        processedFrames: 0,
        estimatedTotalFrames: metadata.estimatedTotalFrames,
        remainingFrames: metadata.estimatedTotalFrames,
        processingFps: 0,
        etaSeconds: null,
        stageLabel: 'Refining target bitrate in corrective pass...',
      });
      const refinedPlan: VideoEncodingPlan = {
        ...plan,
        targetVideoBitrateBps: refinedBitrate,
      };
      encodeOut = await runEncodePass(refinedPlan);
      blob = new Blob([encodeOut.buffer], { type: plan.outputMimeType });
    }
  }

  const val = await validateExportedVideoContainer({
    blob,
    expectedWidth: plan.targetWidth,
    expectedHeight: plan.targetHeight,
    expectedFps: plan.targetFps,
    expectedDurationSeconds: metadata.durationSeconds,
    expectedFrameCount: encodeOut.totalFramesProcessed,
    expectedHasAudio: plan.audioMode !== 'mute' && metadata.hasAudio,
    expectedAudioCodec: metadata.audioCodec,
    attemptedLossless: false,
    previewTimestamp: metadata.previewTimestamp,
    capturedPreviewFrame: encodeOut.capturedPreviewFrame,
  });

  const targetAchieved =
    targetBytesRequested === null || blob.size <= targetBytesRequested * 1.05;
  if (targetBytesRequested !== null && !targetAchieved) {
    warnings.push(
      `Actual compressed output (${formatBytes(blob.size)}) is slightly above requested target (${formatBytes(
        targetBytesRequested
      )}) to preserve minimum perceptual quality at ${val.width}×${val.height}.`
    );
  }
  if (blob.size >= metadata.fileSizeBytes && targetBytesRequested === null) {
    warnings.push(
      `Compressed size (${formatBytes(blob.size)}) did not beat original (${formatBytes(
        metadata.fileSizeBytes
      )}); try "Balanced" or "Small File" tier or AV1/HEVC codec.`
    );
  }

  const canvas = document.createElement('canvas');
  canvas.width = val.width;
  canvas.height = val.height;
  const ctx = canvas.getContext('2d');
  let afterPreviewImageUrl = '';
  if (ctx) {
    ctx.putImageData(
      new ImageData(new Uint8ClampedArray(val.afterPreviewFrameRgba), val.width, val.height),
      0,
      0
    );
    afterPreviewImageUrl = canvas.toDataURL('image/png');
  }

  const savedBytes = metadata.fileSizeBytes - blob.size;
  const compressionRatioPercent =
    metadata.fileSizeBytes > 0
      ? Number((((metadata.fileSizeBytes - blob.size) / metadata.fileSizeBytes) * 100).toFixed(1))
      : 0;

  return {
    originalFilename: metadata.filename,
    outputFilename: buildCompressedVideoFilename(metadata.filename, plan.outputExtension),
    blob,
    url: URL.createObjectURL(blob),
    afterPreviewImageUrl,
    originalWidth: metadata.width,
    originalHeight: metadata.height,
    outputWidth: val.width,
    outputHeight: val.height,
    originalFps: metadata.fps,
    outputFps: val.fps,
    originalDuration: Number(metadata.durationSeconds.toFixed(2)),
    outputDuration: Number(val.durationSeconds.toFixed(2)),
    originalSizeBytes: metadata.fileSizeBytes,
    outputSizeBytes: blob.size,
    estimatedOutputSizeBytes: plan.estimatedOutputBytes,
    savedBytes,
    compressionRatioPercent,
    outputCodecLabel: (val.videoCodec || plan.mediabunnyCodec).toUpperCase(),
    outputBitrateBps: val.averageBitrateBps || plan.targetVideoBitrateBps,
    hasAudioOriginal: metadata.hasAudio,
    hasAudioOutput: val.hasAudio,
    audioSummary: !metadata.hasAudio
      ? 'No source audio'
      : plan.audioMode === 'mute'
        ? 'Muted / Removed'
        : plan.audioMode === 'copy'
          ? `Original (${val.audioCodec?.toUpperCase() || 'Copied'})`
          : `Encoded (${val.audioCodec?.toUpperCase() || 'AAC'} ${options.audioBitrateKbps} kbps)`,
    audioSyncDeltaSeconds: val.audioSyncDeltaSeconds,
    audioSynced: val.audioSynced,
    monotonicTimestamps: val.monotonicTimestamps,
    targetBytesRequested,
    targetAchieved,
    processingTimeMs: Math.round(performance.now() - startedAt),
    warnings,
  };
}

async function runMainThreadCompressFallback(
  file: File,
  metadata: EnhancedVideoSourceInfo,
  plan: VideoEncodingPlan,
  callbacks: {
    onProgress?: (prog: EnhancedVideoProgress) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  }
) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  const target = new BufferTarget();
  const outputFormat =
    plan.targetFormat === 'webm'
      ? new WebMOutputFormat()
      : new Mp4OutputFormat({ fastStart: 'in-memory' });
  const output = new Output({ format: outputFormat, target });

  const qualityObj =
    plan.rateControlMode === 'quantizer' && plan.quantizer !== undefined
      ? new Quality({ quantizer: plan.quantizer, bitrate: plan.targetVideoBitrateBps })
      : new Quality({ bitrate: plan.targetVideoBitrateBps });

  const conversion = await Conversion.init({
    input,
    output,
    tracks: 'primary',
    copy: plan.audioMode === 'copy' ? { mode: 'preferred' } : false,
    showWarnings: false,
    video: {
      codec: plan.mediabunnyCodec,
      quality: qualityObj,
      forceTranscode: true,
      width: plan.targetWidth !== metadata.width ? plan.targetWidth : undefined,
      height: plan.targetHeight !== metadata.height ? plan.targetHeight : undefined,
      fit: plan.targetWidth !== metadata.width || plan.targetHeight !== metadata.height ? 'contain' : undefined,
      frameRate: plan.preserveSourceFps ? undefined : plan.targetFps,
    },
    audio:
      plan.audioMode === 'mute' || !metadata.hasAudio
        ? { discard: true }
        : plan.audioMode === 'transcode'
          ? {
              codec: plan.targetFormat === 'webm' ? 'opus' : 'aac',
              quality: new Quality({ bitrate: plan.targetAudioBitrateBps }),
              forceTranscode: true,
            }
          : {},
  });

  callbacks.onCancelReady?.(() => {
    void conversion.cancel();
  });

  conversion.onProgress = (prog, sec) => {
    callbacks.onProgress?.({
      progress: prog,
      processedFrames: Math.round((sec / Math.max(0.05, metadata.durationSeconds)) * metadata.estimatedTotalFrames),
      estimatedTotalFrames: metadata.estimatedTotalFrames,
      remainingFrames: 0,
      processingFps: 0,
      etaSeconds: null,
      stageLabel: `Compressing ${plan.codecChoice.toUpperCase()}...`,
    });
  };

  try {
    await conversion.execute();
  } finally {
    input.dispose();
  }

  return {
    buffer: target.buffer!,
    totalFramesProcessed: metadata.estimatedTotalFrames,
    capturedPreviewFrame: null,
    temporalStats: { sceneCuts: 0, flickerSuppressionPercent: 0 },
  };
}
