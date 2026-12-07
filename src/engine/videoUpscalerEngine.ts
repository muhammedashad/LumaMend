import {
  ConversionCanceledError,
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  VideoSample,
  WebMOutputFormat,
} from 'mediabunny';
import {
  detectHardwareCapabilities,
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from './capabilities';
import { validateExportedVideoContainer } from './exportValidation';
import { type ExportQualityTier, lanczosResampleRgba } from './imageCodec';
import {
  AdaptiveVideoUpscaleEngine,
  type UpscaleExecutionProvider,
  type VideoUpscalePerformanceMode,
} from './neuralTiledUpscaler';
import {
  TemporalConsistencyStabilizer,
  buildEnhancedVideoPlan,
  resolveAspectPreservedVideoSize,
  type EnhancedVideoProgress,
  type EnhancedVideoSourceInfo,
  type VideoEncodingPlan,
  type VideoResolutionPreset,
  type VideoStageTimings,
} from './videoEnhancementShared';
import type {
  VideoEnhanceWorkerInbound,
  VideoEnhanceWorkerOutbound,
} from '@/workers/videoEnhance.worker';

export interface VideoUpscaleOptions {
  scaleFactor: 1 | 2 | 4;
  resolutionPreset: VideoResolutionPreset;
  codecChoice: VideoEncoderChoice;
  qualityTier: ExportQualityTier;
  useNeuralPerFrame: boolean;
  performanceMode?: VideoUpscalePerformanceMode;
  noiseReduction?: number;
  artifactReduction?: number;
  detailEnhancement?: number;
  temporalStrength: number; // 0..0.6
  preserveSourceFps: boolean;
  explicitFps?: number;
  preserveAudioPassthrough: boolean;
}

export interface UpscaledVideoResult {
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
  outputCodecLabel: string;
  hasAudioOriginal: boolean;
  hasAudioOutput: boolean;
  audioSyncDeltaSeconds: number | null;
  audioSynced: boolean;
  monotonicTimestamps: boolean;
  sceneCutsDetected: number;
  flickerSuppressionPercent: number;
  aspectRatioPreserved: boolean;
  processingTimeMs: number;
  performanceMode: VideoUpscalePerformanceMode;
  executionProvider: UpscaleExecutionProvider | 'direct';
  hardwareVideoEncoder: boolean;
  timings: VideoStageTimings;
  warnings: string[];
}

export function buildUpscaledVideoFilename(
  originalName: string,
  scale: 1 | 2 | 4,
  ext: string
): string {
  const dotIdx = originalName.lastIndexOf('.');
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  const tag = scale === 1 ? '_enhanced' : `_${scale}x_upscaled`;
  return `${base}${tag}.${ext.replace(/^\./, '')}`;
}

export async function runVideoUpscaleJob(
  file: File,
  metadata: EnhancedVideoSourceInfo,
  options: VideoUpscaleOptions,
  caps?: HardwareCapabilityProfile,
  callbacks: {
    onProgress?: (prog: EnhancedVideoProgress) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  } = {}
): Promise<UpscaledVideoResult> {
  const hw = caps ?? (await detectHardwareCapabilities());
  const startedAt = performance.now();

  const resolvedDims =
    options.resolutionPreset === 'original' ||
    options.resolutionPreset === '2x' ||
    options.resolutionPreset === '4x'
      ? resolveAspectPreservedVideoSize(
          metadata.width,
          metadata.height,
          options.scaleFactor === 1
            ? 'original'
            : options.scaleFactor === 2
              ? '2x'
              : '4x'
        )
      : resolveAspectPreservedVideoSize(
          metadata.width,
          metadata.height,
          options.resolutionPreset
        );

  // Check hardware & memory guardrails before touching encoder
  const effectiveScale: 1 | 2 | 4 =
    resolvedDims.width / metadata.width >= 3.2
      ? 4
      : resolvedDims.width / metadata.width >= 1.5
        ? 2
        : 1;
  const feasibility = evaluateUpscaleFeasibility(
    'video',
    metadata.width,
    metadata.height,
    effectiveScale,
    hw
  );
  if (!feasibility.allowed) {
    throw new Error(
      feasibility.reason ||
        `Device memory/GPU cannot safely run ${effectiveScale}× on ${metadata.width}×${metadata.height} video.`
    );
  }

  const plan = await buildEnhancedVideoPlan({
    meta: metadata,
    codecChoice: options.codecChoice,
    qualityTier: options.qualityTier,
    targetWidth: resolvedDims.width,
    targetHeight: resolvedDims.height,
    preserveSourceFps: options.preserveSourceFps,
    explicitFps: options.explicitFps,
    rateMode: 'constant-quality',
    audioMode: options.preserveAudioPassthrough ? 'copy' : 'transcode',
    audioBitrateKbps: 192,
    capabilities: hw,
  });

  const warnings: string[] = [...plan.notices];
  if (feasibility.warning) warnings.push(feasibility.warning);

  const workerSupported = hw.hasWebWorkers && hw.hasOffscreenCanvas;
  const effectivePerformanceMode: VideoUpscalePerformanceMode =
    options.performanceMode ?? (options.useNeuralPerFrame ? 'balanced' : 'fast');

  const jobOutput = workerSupported
    ? await executeWorkerVideoJob(
        'upscale',
        file,
        metadata,
        plan,
        {
          scaleFactor: effectiveScale,
          useNeuralPerFrame: options.useNeuralPerFrame,
          performanceMode: effectivePerformanceMode,
          noiseReduction: options.noiseReduction ?? 20,
          artifactReduction: options.artifactReduction ?? 30,
          detailEnhancement: options.detailEnhancement ?? 25,
          temporalStrength: options.temporalStrength,
          lowMemoryMode: hw.isLowMemoryDevice,
        },
        callbacks
      )
    : await executeMainThreadUpscaleFallback(
        file,
        metadata,
        plan,
        effectiveScale,
        effectivePerformanceMode,
        options.temporalStrength,
        hw.isLowMemoryDevice,
        callbacks
      );

  callbacks.onProgress?.({
    progress: 0.98,
    processedFrames: jobOutput.totalFramesProcessed,
    estimatedTotalFrames: metadata.estimatedTotalFrames,
    remainingFrames: 0,
    processingFps: 0,
    etaSeconds: null,
    stageKey: 'finalizing',
    executionProvider: jobOutput.executionProvider,
    hardwareVideoEncoder: jobOutput.hardwareVideoEncoder,
    stageLabel: 'Validating container streams, dimensions, FPS & A/V sync…',
  });

  const tVal0 = performance.now();
  const blob = new Blob([jobOutput.buffer], { type: plan.outputMimeType });
  const val = await validateExportedVideoContainer({
    blob,
    expectedWidth: plan.targetWidth,
    expectedHeight: plan.targetHeight,
    expectedFps: plan.targetFps,
    expectedDurationSeconds: metadata.durationSeconds,
    expectedFrameCount: jobOutput.totalFramesProcessed,
    expectedHasAudio: plan.audioMode !== 'mute' && metadata.hasAudio,
    expectedAudioCodec: metadata.audioCodec,
    attemptedLossless: false,
    previewTimestamp: metadata.previewTimestamp,
    capturedPreviewFrame: jobOutput.capturedPreviewFrame,
  });
  const validationMs = Math.round(performance.now() - tVal0);

  const aspectDelta = Math.abs(metadata.width / metadata.height - val.width / val.height);
  if (aspectDelta > 0.015) {
    throw new Error('Upscaled video validation failed: source aspect ratio was distorted.');
  }

  const totalTimeMs = Math.round(performance.now() - startedAt);
  const timings: VideoStageTimings = {
    modelInitMs: jobOutput.timings?.modelInitMs ?? 0,
    modelWarmupMs: jobOutput.timings?.modelWarmupMs ?? 0,
    decodeMs: jobOutput.timings?.decodeMs ?? 0,
    aiInferenceMs: jobOutput.timings?.aiInferenceMs ?? 0,
    frameTransferMs: jobOutput.timings?.frameTransferMs ?? 0,
    encodeMs: jobOutput.timings?.encodeMs ?? 0,
    audioMuxMs: jobOutput.timings?.audioMuxMs ?? 0,
    validationMs,
    totalMs: totalTimeMs,
    peakHeapMb: jobOutput.timings?.peakHeapMb,
    provider: jobOutput.executionProvider ?? 'unavailable',
    hardwareVideoEncoder: Boolean(jobOutput.hardwareVideoEncoder),
  };

  const canvas = document.createElement('canvas');
  canvas.width = val.width;
  canvas.height = val.height;
  const ctx = canvas.getContext('2d');
  let afterPreviewImageUrl = '';
  if (ctx) {
    ctx.putImageData(new ImageData(new Uint8ClampedArray(val.afterPreviewFrameRgba), val.width, val.height), 0, 0);
    afterPreviewImageUrl = canvas.toDataURL('image/png');
  }

  return {
    originalFilename: metadata.filename,
    outputFilename: buildUpscaledVideoFilename(
      metadata.filename,
      effectiveScale,
      plan.outputExtension
    ),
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
    outputCodecLabel: (val.videoCodec || plan.mediabunnyCodec).toUpperCase(),
    hasAudioOriginal: metadata.hasAudio,
    hasAudioOutput: val.hasAudio,
    audioSyncDeltaSeconds: val.audioSyncDeltaSeconds,
    audioSynced: val.audioSynced,
    monotonicTimestamps: val.monotonicTimestamps,
    sceneCutsDetected: jobOutput.temporalStats.sceneCuts,
    flickerSuppressionPercent: jobOutput.temporalStats.flickerSuppressionPercent,
    aspectRatioPreserved: aspectDelta <= 0.015,
    processingTimeMs: totalTimeMs,
    performanceMode: effectivePerformanceMode,
    executionProvider: timings.provider,
    hardwareVideoEncoder: timings.hardwareVideoEncoder,
    timings,
    warnings,
  };
}

export function executeWorkerVideoJob(
  mode: 'upscale' | 'compress',
  file: File,
  metadata: EnhancedVideoSourceInfo,
  plan: VideoEncodingPlan,
  upscaleOptions: {
    scaleFactor: 1 | 2 | 4;
    useNeuralPerFrame: boolean;
    performanceMode?: VideoUpscalePerformanceMode;
    noiseReduction?: number;
    artifactReduction?: number;
    detailEnhancement?: number;
    temporalStrength: number;
    lowMemoryMode?: boolean;
  } | undefined,
  callbacks: {
    onProgress?: (prog: EnhancedVideoProgress) => void;
    onCancelReady?: (cancelFn: () => void) => void;
  }
): Promise<{
  buffer: ArrayBuffer;
  totalFramesProcessed: number;
  capturedPreviewFrame: Uint8ClampedArray | null;
  executionProvider: UpscaleExecutionProvider | 'direct';
  hardwareVideoEncoder: boolean;
  timings: VideoStageTimings;
  temporalStats: { sceneCuts: number; flickerSuppressionPercent: number };
}> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../workers/videoEnhance.worker.ts', import.meta.url),
      { type: 'module' }
    );
    let settled = false;
    let cancelTimer: number | undefined;

    callbacks.onCancelReady?.(() => {
      if (settled) return;
      worker.postMessage({ type: 'cancel' } satisfies VideoEnhanceWorkerInbound);
      cancelTimer = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          worker.terminate();
          reject(new ConversionCanceledError('Video task canceled by user.'));
        }
      }, 650);
    });

    worker.onmessage = (ev: MessageEvent<VideoEnhanceWorkerOutbound>) => {
      const msg = ev.data;
      if (msg.type === 'progress') {
        callbacks.onProgress?.(msg.progress);
      } else if (msg.type === 'done') {
        if (settled) return;
        settled = true;
        if (cancelTimer !== undefined) window.clearTimeout(cancelTimer);
        worker.terminate();
        resolve({
          buffer: msg.buffer,
          totalFramesProcessed: msg.totalFramesProcessed,
          capturedPreviewFrame: msg.capturedPreviewBuffer
            ? new Uint8ClampedArray(msg.capturedPreviewBuffer)
            : null,
          executionProvider: msg.executionProvider,
          hardwareVideoEncoder: msg.hardwareVideoEncoder,
          timings: msg.timings,
          temporalStats: msg.temporalStats,
        });
      } else if (msg.type === 'error') {
        if (settled) return;
        settled = true;
        if (cancelTimer !== undefined) window.clearTimeout(cancelTimer);
        worker.terminate();
        reject(
          msg.canceled
            ? new ConversionCanceledError(msg.message)
            : new Error(msg.message)
        );
      }
    };

    worker.onerror = (err) => {
      if (settled) return;
      settled = true;
      if (cancelTimer !== undefined) window.clearTimeout(cancelTimer);
      worker.terminate();
      reject(new Error(err.message || 'Video enhancement worker crashed.'));
    };

    worker.postMessage({
      type: 'start',
      mode,
      file,
      sourceWidth: metadata.width,
      sourceHeight: metadata.height,
      durationSeconds: metadata.durationSeconds,
      estimatedTotalFrames: metadata.estimatedTotalFrames,
      previewTimestamp: metadata.previewTimestamp,
      plan,
      upscaleOptions,
    } satisfies VideoEnhanceWorkerInbound);
  });
}

async function executeMainThreadUpscaleFallback(
  file: File,
  metadata: EnhancedVideoSourceInfo,
  plan: VideoEncodingPlan,
  scaleFactor: 1 | 2 | 4,
  performanceMode: VideoUpscalePerformanceMode,
  temporalStrength: number,
  lowMemoryMode: boolean,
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

  const srcCanvas = document.createElement('canvas');
  srcCanvas.width = metadata.width;
  srcCanvas.height = metadata.height;
  const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true })!;
  const dstCanvas = document.createElement('canvas');
  dstCanvas.width = plan.targetWidth;
  dstCanvas.height = plan.targetHeight;
  const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true })!;
  const dstImageData = dstCtx.createImageData(plan.targetWidth, plan.targetHeight);

  const adaptiveEngine = new AdaptiveVideoUpscaleEngine();
  const warmupTel = await adaptiveEngine.warmup(scaleFactor, true);
  const stabilizer = new TemporalConsistencyStabilizer();
  let processedFrames = 0;
  let capturedPreviewFrame: Uint8ClampedArray | null = null;
  const startedAt = performance.now();
  let decodeMs = 0;
  let aiInferenceMs = 0;
  let frameTransferMs = 0;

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
      processedWidth: plan.targetWidth,
      processedHeight: plan.targetHeight,
      frameRate: plan.preserveSourceFps ? undefined : plan.targetFps,
      process: async (sample: VideoSample) => {
        const tD0 = performance.now();
        srcCtx.clearRect(0, 0, metadata.width, metadata.height);
        sample.draw(srcCtx, 0, 0, metadata.width, metadata.height);
        const srcRgba = srcCtx.getImageData(0, 0, metadata.width, metadata.height).data;
        decodeMs += Math.round(performance.now() - tD0);

        const tP0 = performance.now();
        const frameOut = await adaptiveEngine.processVideoFrame({
          srcRgba,
          srcWidth: metadata.width,
          srcHeight: metadata.height,
          targetWidth: plan.targetWidth,
          targetHeight: plan.targetHeight,
          scaleFactor,
          frameIndex: processedFrames,
          performanceMode,
          noiseReduction: 20,
          artifactReduction: 30,
          detailEnhancement: 25,
          lowMemoryMode,
        });
        aiInferenceMs += frameOut.inferenceMs;

        let outRgba = frameOut.rgba;
        if (outRgba.length !== plan.targetWidth * plan.targetHeight * 4) {
          outRgba = lanczosResampleRgba(
            outRgba,
            metadata.width * scaleFactor,
            metadata.height * scaleFactor,
            plan.targetWidth,
            plan.targetHeight
          );
        }

        const stab = stabilizer.processUpscaledFrame(
          srcRgba,
          metadata.width,
          metadata.height,
          outRgba,
          plan.targetWidth,
          plan.targetHeight,
          temporalStrength
        );
        dstImageData.data.set(stab);
        dstCtx.putImageData(dstImageData, 0, 0);
        frameTransferMs += Math.max(0, Math.round(performance.now() - tP0) - frameOut.inferenceMs);
        if (!capturedPreviewFrame && sample.timestamp >= metadata.previewTimestamp - 0.05) {
          capturedPreviewFrame = new Uint8ClampedArray(stab);
        }
        processedFrames++;
        callbacks.onProgress?.({
          progress: Math.min(0.94, processedFrames / Math.max(1, metadata.estimatedTotalFrames)),
          processedFrames,
          estimatedTotalFrames: metadata.estimatedTotalFrames,
          remainingFrames: Math.max(0, metadata.estimatedTotalFrames - processedFrames),
          processingFps: processedFrames >= 2 ? Number((processedFrames / Math.max(0.1, (performance.now() - startedAt) / 1000)).toFixed(2)) : 0,
          etaSeconds: null,
          stageKey: 'ai-upscaling',
          executionProvider: frameOut.provider,
          hardwareVideoEncoder: false,
          stageLabel: `Upscaling frame ${processedFrames}/${metadata.estimatedTotalFrames}...`,
        });
        return new VideoSample(dstCanvas, {
          timestamp: sample.timestamp,
          duration: sample.duration,
        });
      },
    },
    audio: metadata.hasAudio && plan.audioMode !== 'mute' ? {} : { discard: true },
  });

  callbacks.onCancelReady?.(() => {
    void conversion.cancel();
    void adaptiveEngine.dispose();
  });

  try {
    await conversion.execute();
  } finally {
    await adaptiveEngine.dispose();
    input.dispose();
  }

  return {
    buffer: target.buffer!,
    totalFramesProcessed: processedFrames,
    capturedPreviewFrame,
    executionProvider: warmupTel.provider,
    hardwareVideoEncoder: false,
    timings: {
      modelInitMs: warmupTel.modelLoadMs,
      modelWarmupMs: warmupTel.modelWarmupMs,
      decodeMs,
      aiInferenceMs,
      frameTransferMs,
      encodeMs: 0,
      audioMuxMs: 0,
      validationMs: 0,
      totalMs: Math.round(performance.now() - startedAt),
      peakHeapMb: undefined,
      provider: warmupTel.provider,
      hardwareVideoEncoder: false,
    } satisfies VideoStageTimings,
    temporalStats: {
      sceneCuts: stabilizer.sceneCuts,
      flickerSuppressionPercent: stabilizer.getAverageFlickerSuppressionPercent(),
    },
  };
}
