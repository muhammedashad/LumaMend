import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  VideoSample,
  WebMOutputFormat,
  type VideoCodec,
} from 'mediabunny';
import {
  TemporalConsistencyStabilizer,
  type EnhancedVideoProgress,
  type VideoEncodingPlan,
  type VideoStageTimings,
} from '@/engine/videoEnhancementShared';
import {
  AdaptiveVideoUpscaleEngine,
  throwIfAborted,
  type UpscaleExecutionProvider,
  type VideoUpscalePerformanceMode,
} from '@/engine/neuralTiledUpscaler';

export interface VideoEnhanceWorkerStartMsg {
  type: 'start';
  mode: 'upscale' | 'compress';
  file: File;
  sourceWidth: number;
  sourceHeight: number;
  durationSeconds: number;
  estimatedTotalFrames: number;
  previewTimestamp: number;
  plan: VideoEncodingPlan;
  upscaleOptions?: {
    scaleFactor: 1 | 2 | 4;
    useNeuralPerFrame: boolean;
    performanceMode?: VideoUpscalePerformanceMode;
    noiseReduction?: number;
    artifactReduction?: number;
    detailEnhancement?: number;
    temporalStrength: number;
    lowMemoryMode?: boolean;
  };
}

export type VideoEnhanceWorkerInbound =
  | VideoEnhanceWorkerStartMsg
  | { type: 'cancel' };

export type VideoEnhanceWorkerOutbound =
  | { type: 'progress'; progress: EnhancedVideoProgress }
  | {
      type: 'done';
      buffer: ArrayBuffer;
      totalFramesProcessed: number;
      capturedPreviewBuffer: ArrayBuffer | null;
      executionProvider: UpscaleExecutionProvider | 'direct';
      hardwareVideoEncoder: boolean;
      timings: VideoStageTimings;
      temporalStats: {
        sceneCuts: number;
        flickerSuppressionPercent: number;
      };
    }
  | { type: 'error'; message: string; canceled?: boolean };

let activeConversion: Conversion | null = null;
let canceled = false;
let activeAbortController: AbortController | null = null;
let sharedEngine: AdaptiveVideoUpscaleEngine | null = null;

async function probeHardwareVideoEncoderSupport(
  codec: VideoCodec,
  width: number,
  height: number,
  bitrateBps: number,
  fps: number
): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  const pixels = width * height;
  const codecStr =
    codec === 'avc'
      ? pixels > 2_200_000
        ? 'avc1.640033'
        : 'avc1.640028'
      : codec === 'hevc'
        ? pixels > 2_200_000
          ? 'hvc1.1.6.L150.B0'
          : 'hvc1.1.6.L93.B0'
        : codec === 'av1'
          ? 'av01.0.08M.08'
          : 'vp09.00.41.08';

  try {
    const res = await VideoEncoder.isConfigSupported({
      codec: codecStr,
      width,
      height,
      bitrate: bitrateBps,
      framerate: Math.max(1, fps),
      hardwareAcceleration: 'prefer-hardware',
    });
    return Boolean(res.supported) && res.config?.hardwareAcceleration !== 'prefer-software';
  } catch {
    return false;
  }
}

function readHeapMb(): number | undefined {
  const perf = performance as Performance & { memory?: { usedJSHeapSize?: number } };
  if (perf.memory?.usedJSHeapSize) {
    return Math.round(perf.memory.usedJSHeapSize / (1024 * 1024));
  }
  return undefined;
}

async function runJob(msg: VideoEnhanceWorkerStartMsg): Promise<void> {
  canceled = false;
  activeAbortController?.abort();
  const abortCtrl = new AbortController();
  activeAbortController = abortCtrl;

  const { mode, file, sourceWidth, sourceHeight, durationSeconds, estimatedTotalFrames, plan, upscaleOptions } = msg;
  const startedAt = performance.now();
  const performanceMode: VideoUpscalePerformanceMode =
    upscaleOptions?.performanceMode ??
    (upscaleOptions?.useNeuralPerFrame === false ? 'fast' : 'balanced');
  const scaleFactor = upscaleOptions?.scaleFactor ?? 2;

  if (!sharedEngine) {
    sharedEngine = new AdaptiveVideoUpscaleEngine();
  }
  const engine = sharedEngine;

  let modelInitMs = 0;
  let modelWarmupMs = 0;
  let decodeMs = 0;
  let aiInferenceMs = 0;
  let frameTransferMs = 0;
  let peakHeapMb = readHeapMb() ?? 0;

  let executionProvider: UpscaleExecutionProvider | 'direct' = mode === 'compress' ? 'direct' : 'wasm';
  const hardwareVideoEncoder = await probeHardwareVideoEncoderSupport(
    plan.mediabunnyCodec,
    plan.targetWidth,
    plan.targetHeight,
    plan.targetVideoBitrateBps,
    plan.targetFps
  );

  if (mode === 'upscale') {
    self.postMessage({
      type: 'progress',
      progress: {
        progress: 0.02,
        processedFrames: 0,
        estimatedTotalFrames,
        remainingFrames: estimatedTotalFrames,
        processingFps: 0,
        etaSeconds: null,
        stageKey: 'loading-model',
        executionProvider: executionProvider === 'direct' ? 'unavailable' : executionProvider,
        hardwareVideoEncoder,
        stageLabel:
          scaleFactor === 1 || performanceMode === 'fast'
            ? 'Preparing direct enhancement buffers…'
            : 'Loading AI model & running WebGPU warmup…',
      },
    } satisfies VideoEnhanceWorkerOutbound);

    const warmupTel = await engine.warmup(
      scaleFactor,
      true,
      abortCtrl.signal,
      performanceMode
    );
    modelInitMs = warmupTel.modelLoadMs;
    modelWarmupMs = warmupTel.modelWarmupMs;
    executionProvider =
      performanceMode === 'fast' || (scaleFactor === 1 && performanceMode !== 'quality')
        ? 'direct'
        : warmupTel.provider;

    self.postMessage({
      type: 'progress',
      progress: {
        progress: 0.06,
        processedFrames: 0,
        estimatedTotalFrames,
        remainingFrames: estimatedTotalFrames,
        processingFps: 0,
        etaSeconds: null,
        stageKey: 'decoding',
        executionProvider,
        hardwareVideoEncoder,
        stageLabel:
          executionProvider === 'webgpu'
            ? `Model ready (WebGPU GPU${warmupTel.gpuAdapterLabel ? `: ${warmupTel.gpuAdapterLabel}` : ''}). Initializing video pipeline…`
            : executionProvider === 'wasm'
              ? 'Model ready (WebAssembly CPU fallback). Initializing video pipeline…'
              : 'Direct pixel enhancer ready. Initializing video pipeline…',
        timings: { modelInitMs, modelWarmupMs, hardwareVideoEncoder, provider: executionProvider },
      },
    } satisfies VideoEnhanceWorkerOutbound);
  }

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    throwIfAborted(abortCtrl.signal);
    const target = new BufferTarget();
    const outputFormat =
      plan.targetFormat === 'webm'
        ? new WebMOutputFormat()
        : new Mp4OutputFormat({ fastStart: 'in-memory' });
    const output = new Output({ format: outputFormat, target });

    const qualityObj =
      plan.rateControlMode === 'quantizer' && plan.quantizer !== undefined
        ? new Quality({
            quantizer: plan.quantizer,
            bitrate: plan.targetVideoBitrateBps,
            bitrateMode: 'variable',
          })
        : new Quality({
            bitrate: plan.targetVideoBitrateBps,
            bitrateMode: 'variable',
          });

    let processedFrames = 0;
    let firstFrameProcessedAt = 0;
    let lastFrameDoneAt = 0;
    let lastEmitMs = 0;
    let capturedPreview: Uint8ClampedArray | null = null;
    const stabilizer = new TemporalConsistencyStabilizer();

    const needsCustomFrameLoop = mode === 'upscale';
    let srcCanvas: OffscreenCanvas | null = null;
    let srcCtx: OffscreenCanvasRenderingContext2D | null = null;
    let dstCanvas: OffscreenCanvas | null = null;
    let dstCtx: OffscreenCanvasRenderingContext2D | null = null;
    let dstImageData: ImageData | null = null;

    if (needsCustomFrameLoop) {
      srcCanvas = new OffscreenCanvas(sourceWidth, sourceHeight);
      srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
      dstCanvas = new OffscreenCanvas(plan.targetWidth, plan.targetHeight);
      dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true });
      if (!srcCtx || !dstCtx) {
        throw new Error('OffscreenCanvas 2D context is unavailable inside video enhancement worker.');
      }
      dstImageData = dstCtx.createImageData(plan.targetWidth, plan.targetHeight);
    }

    const audioConfig =
      plan.audioMode === 'mute'
        ? { discard: true }
        : plan.audioMode === 'transcode'
          ? {
              codec: (plan.targetFormat === 'webm' ? 'opus' : 'aac') as 'opus' | 'aac',
              quality: new Quality({
                bitrate: plan.targetAudioBitrateBps,
                bitrateMode: 'variable',
              }),
              forceTranscode: true,
            }
          : {};

    const buildVideoOptions = (hwAccel: 'prefer-hardware' | 'no-preference') =>
      needsCustomFrameLoop
        ? {
            codec: plan.mediabunnyCodec,
            quality: qualityObj,
            forceTranscode: true,
            hardwareAcceleration: hwAccel,
            frameRate: plan.preserveSourceFps ? undefined : plan.targetFps,
            processedWidth: plan.targetWidth,
            processedHeight: plan.targetHeight,
            process: async (sample: VideoSample) => {
              if (canceled || abortCtrl.signal.aborted) {
                throw new ConversionCanceledError('Video task canceled by user.');
              }

              const tDec0 = performance.now();
              srcCtx!.clearRect(0, 0, sourceWidth, sourceHeight);
              sample.draw(srcCtx!, 0, 0, sourceWidth, sourceHeight);
              const srcRgba = srcCtx!.getImageData(0, 0, sourceWidth, sourceHeight).data;
              decodeMs += Math.round(performance.now() - tDec0);

              const tProc0 = performance.now();
              const frameResult = await engine.processVideoFrame({
                srcRgba,
                srcWidth: sourceWidth,
                srcHeight: sourceHeight,
                targetWidth: plan.targetWidth,
                targetHeight: plan.targetHeight,
                scaleFactor,
                frameIndex: processedFrames,
                performanceMode,
                noiseReduction: upscaleOptions?.noiseReduction ?? 20,
                artifactReduction: upscaleOptions?.artifactReduction ?? 30,
                detailEnhancement: upscaleOptions?.detailEnhancement ?? 25,
                lowMemoryMode: Boolean(upscaleOptions?.lowMemoryMode),
                signal: abortCtrl.signal,
              });
              executionProvider =
                performanceMode === 'fast' || (scaleFactor === 1 && performanceMode !== 'quality')
                  ? 'direct'
                  : frameResult.provider;
              aiInferenceMs += frameResult.inferenceMs;

              const stabilized = stabilizer.processUpscaledFrame(
                srcRgba,
                sourceWidth,
                sourceHeight,
                frameResult.rgba,
                plan.targetWidth,
                plan.targetHeight,
                upscaleOptions?.temporalStrength ?? 0.35
              );

              dstImageData!.data.set(stabilized);
              dstCtx!.putImageData(dstImageData!, 0, 0);
              const frameTotalMs = Math.round(performance.now() - tProc0);
              frameTransferMs += Math.max(0, frameTotalMs - frameResult.inferenceMs);

              if (
                !capturedPreview ||
                Math.abs(sample.timestamp - msg.previewTimestamp) < Math.max(0.08, 1 / Math.max(1, plan.targetFps))
              ) {
                if (!capturedPreview) {
                  capturedPreview = new Uint8ClampedArray(stabilized);
                } else if (Math.abs(sample.timestamp - msg.previewTimestamp) < 0.25) {
                  capturedPreview = new Uint8ClampedArray(stabilized);
                }
              }

              processedFrames++;
              const curHeap = readHeapMb();
              if (curHeap && curHeap > peakHeapMb) peakHeapMb = curHeap;
              const nowMs = performance.now();
              if (processedFrames === 1) firstFrameProcessedAt = nowMs;
              lastFrameDoneAt = nowMs;

              const elapsedSinceFrame1Sec = Math.max(0.05, (nowMs - (firstFrameProcessedAt || startedAt)) / 1000);
              const fps =
                processedFrames >= 2
                  ? Math.max(0.01, (processedFrames - 1) / elapsedSinceFrame1Sec)
                  : Math.max(0.01, processedFrames / Math.max(0.1, (nowMs - startedAt) / 1000));
              const remainingFrames = Math.max(0, estimatedTotalFrames - processedFrames);
              const etaSeconds = processedFrames >= 2 ? remainingFrames / fps : null;

              if (nowMs - lastEmitMs > 140 || processedFrames === 1 || processedFrames === estimatedTotalFrames) {
                lastEmitMs = nowMs;
                const stageLabel =
                  frameResult.pathUsed === 'neural-keyframe'
                    ? `AI upscaling frame ${processedFrames}/${estimatedTotalFrames} (${executionProvider === 'webgpu' ? 'WebGPU' : 'WASM CPU'})`
                    : frameResult.pathUsed === 'hybrid-tile-neural'
                      ? `Motion-gated neural tile pass ${processedFrames}/${estimatedTotalFrames}`
                      : `Adaptive enhancement pass ${processedFrames}/${estimatedTotalFrames}`;
                self.postMessage({
                  type: 'progress',
                  progress: {
                    progress: Math.min(0.92, 0.06 + (processedFrames / Math.max(1, estimatedTotalFrames)) * 0.84),
                    processedFrames,
                    estimatedTotalFrames,
                    remainingFrames,
                    processingFps: Number(fps.toFixed(2)),
                    etaSeconds,
                    stageKey: 'ai-upscaling',
                    executionProvider,
                    hardwareVideoEncoder,
                    stageLabel,
                    timings: {
                      modelInitMs,
                      modelWarmupMs,
                      decodeMs,
                      aiInferenceMs,
                      frameTransferMs,
                      peakHeapMb,
                      provider: executionProvider,
                      hardwareVideoEncoder,
                    },
                  },
                } satisfies VideoEnhanceWorkerOutbound);
              }

              return new VideoSample(dstCanvas!, {
                timestamp: sample.timestamp,
                duration: sample.duration,
              });
            },
          }
        : {
            codec: plan.mediabunnyCodec,
            quality: qualityObj,
            forceTranscode: true,
            hardwareAcceleration: hwAccel,
            width: plan.targetWidth !== sourceWidth ? plan.targetWidth : undefined,
            height: plan.targetHeight !== sourceHeight ? plan.targetHeight : undefined,
            fit: plan.targetWidth !== sourceWidth || plan.targetHeight !== sourceHeight ? ('contain' as const) : undefined,
            frameRate: plan.preserveSourceFps ? undefined : plan.targetFps,
          };

    let conversion: Conversion;
    const preferredHw: 'prefer-hardware' | 'no-preference' = hardwareVideoEncoder
      ? 'prefer-hardware'
      : 'no-preference';
    try {
      conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        copy: plan.audioMode === 'copy' ? { mode: 'preferred' } : false,
        showWarnings: false,
        video: buildVideoOptions(preferredHw),
        audio: audioConfig,
      });
    } catch {
      conversion = await Conversion.init({
        input,
        output,
        tracks: 'primary',
        copy: plan.audioMode === 'copy' ? { mode: 'preferred' } : false,
        showWarnings: false,
        video: buildVideoOptions('no-preference'),
        audio: audioConfig,
      });
    }

    activeConversion = conversion;
    if (!conversion.isValid) {
      throw new Error(
        `Browser WebCodecs could not initialize ${plan.mediabunnyCodec.toUpperCase()} encoding for ${plan.targetWidth}×${plan.targetHeight}: ${conversion.discardedTracks.map((d) => d.reason).join(', ') || 'unsupported track configuration'}`
      );
    }

    const tConversionStart = performance.now();
    conversion.onProgress = (prog, processedSec) => {
      const approxFrames = needsCustomFrameLoop
        ? processedFrames
        : Math.min(estimatedTotalFrames, Math.round((processedSec / Math.max(0.05, durationSeconds)) * estimatedTotalFrames));
      const nowMs = performance.now();
      const elapsedSec = Math.max(0.1, (nowMs - startedAt) / 1000);
      const fps = approxFrames / elapsedSec;
      const rem = Math.max(0, estimatedTotalFrames - approxFrames);
      const eta = approxFrames >= 2 && fps > 0 ? rem / fps : null;
      const normPct = needsCustomFrameLoop
        ? Math.min(0.97, Math.max(0.06, 0.06 + prog * 0.91))
        : Math.min(0.97, prog * 0.97);
      const pctDisplay = Math.round(normPct * 100);
      const stageKey = prog >= 0.92 ? 'muxing-audio' : 'encoding';

      self.postMessage({
        type: 'progress',
        progress: {
          progress: normPct,
          processedFrames: approxFrames,
          estimatedTotalFrames,
          remainingFrames: rem,
          processingFps: Number(fps.toFixed(2)),
          etaSeconds: eta,
          stageKey,
          executionProvider,
          hardwareVideoEncoder,
          stageLabel:
            stageKey === 'muxing-audio'
              ? plan.audioMode === 'mute'
                ? 'Finalizing video container…'
                : 'Muxing audio & finalizing MP4/WebM container…'
              : mode === 'compress'
                ? `Re-encoding ${plan.mediabunnyCodec.toUpperCase()} video (${pctDisplay}%)…`
                : `Encoding ${plan.targetWidth}×${plan.targetHeight} stream (${pctDisplay}%)…`,
        },
      } satisfies VideoEnhanceWorkerOutbound);
    };

    await conversion.execute();
    const conversionTotalMs = Math.round(performance.now() - tConversionStart);

    if (canceled || abortCtrl.signal.aborted) {
      throw new ConversionCanceledError('Video task canceled by user.');
    }

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Muxer generated an empty video buffer.');
    }

    const audioMuxMs = lastFrameDoneAt > 0 ? Math.max(0, Math.round(performance.now() - lastFrameDoneAt)) : 0;
    const encodeMs = needsCustomFrameLoop
      ? Math.max(0, conversionTotalMs - decodeMs - aiInferenceMs - frameTransferMs - audioMuxMs)
      : Math.max(0, conversionTotalMs - audioMuxMs);
    const totalMs = Math.round(performance.now() - startedAt);

    const timings: VideoStageTimings = {
      modelInitMs,
      modelWarmupMs,
      decodeMs,
      aiInferenceMs,
      frameTransferMs,
      encodeMs,
      audioMuxMs,
      validationMs: 0,
      totalMs,
      peakHeapMb: peakHeapMb || undefined,
      provider: executionProvider,
      hardwareVideoEncoder,
    };

    const previewBuf = capturedPreview
      ? new Uint8ClampedArray(capturedPreview).buffer
      : null;
    const transfer: Transferable[] = [buffer];
    if (previewBuf) transfer.push(previewBuf);

    self.postMessage(
      {
        type: 'done',
        buffer,
        totalFramesProcessed: Math.max(processedFrames, estimatedTotalFrames),
        capturedPreviewBuffer: previewBuf,
        executionProvider,
        hardwareVideoEncoder,
        timings,
        temporalStats: {
          sceneCuts: stabilizer.sceneCuts,
          flickerSuppressionPercent: stabilizer.getAverageFlickerSuppressionPercent(),
        },
      } satisfies VideoEnhanceWorkerOutbound,
      { transfer }
    );
  } catch (err) {
    const isCanceled = err instanceof ConversionCanceledError || canceled || abortCtrl.signal.aborted;
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : 'Video worker processing failed.',
      canceled: isCanceled,
    } satisfies VideoEnhanceWorkerOutbound);
  } finally {
    if (canceled || abortCtrl.signal.aborted) {
      await engine.dispose().catch(() => undefined);
    }
    activeAbortController = null;
    activeConversion = null;
    input.dispose();
  }
}

self.onmessage = (event: MessageEvent<VideoEnhanceWorkerInbound>) => {
  const msg = event.data;
  if (msg.type === 'cancel') {
    canceled = true;
    activeAbortController?.abort();
    void activeConversion?.cancel().catch(() => undefined);
    void sharedEngine?.dispose().catch(() => undefined);
    return;
  }

  runJob(msg).catch((err) => {
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : 'Video worker failed.',
    } satisfies VideoEnhanceWorkerOutbound);
  });
};
