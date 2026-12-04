import {
  ALL_FORMATS,
  BlobSource,
  BufferTarget,
  Conversion,
  ConversionCanceledError,
  Input,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  Quality,
  VideoSample,
  WebMOutputFormat,
} from 'mediabunny';
import { createVideoTemporalProcessor } from '@/engine/videoTemporal';
import { resolveMaskAndRegion } from '@/engine/reverseAlpha';
import type {
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkRegion,
} from '@/engine/types';
import type { VideoExportPlan, VideoProcessingProgress } from '@/engine/videoPipeline';

export interface VideoWorkerStartMessage {
  type: 'start';
  file: File;
  metadata: {
    width: number;
    height: number;
    durationSeconds: number;
    estimatedTotalFrames: number;
    hasAudio: boolean;
    previewTimestamp: number;
  };
  exportPlan: VideoExportPlan;
  calibration: WatermarkCalibration;
  detection: WatermarkDetectionResult;
  trackDynamicCorner: boolean;
}

export type VideoWorkerInboundMessage =
  | VideoWorkerStartMessage
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'cancel' }
  | {
      type: 'lama-response';
      requestId: number;
      buffer?: ArrayBuffer;
      error?: string;
    };

export type VideoWorkerOutboundMessage =
  | { type: 'progress'; progress: VideoProcessingProgress }
  | { type: 'phase'; phase: 'finalizing' }
  | {
      type: 'lama-request';
      requestId: number;
      patchBuffer: ArrayBuffer;
      maskBuffer: ArrayBuffer;
      patchWidth: number;
      patchHeight: number;
    }
  | {
      type: 'done';
      buffer: ArrayBuffer;
      totalFramesProcessed: number;
      activeRegion: WatermarkRegion;
      capturedPreviewBuffer: ArrayBuffer | null;
    }
  | { type: 'error'; message: string; canceled?: boolean };

let paused = false;
let canceled = false;
let pauseController = new AbortController();
let resumeWaiter: (() => void) | null = null;
let activeConversion: Conversion | null = null;
let nextLamaRequestId = 1;
const pendingLamaRequests = new Map<number, (result: Uint8ClampedArray | null) => void>();

function clearPendingLamaRequests(): void {
  for (const [, resolve] of pendingLamaRequests) {
    resolve(null);
  }
  pendingLamaRequests.clear();
}

function requestLamaKeyframeFromHost(
  patchRgba: Uint8ClampedArray,
  patchMask: Uint8Array,
  patchWidth: number,
  patchHeight: number
): Promise<Uint8ClampedArray | null> {
  if (canceled) return Promise.resolve(null);
  const requestId = nextLamaRequestId++;
  const patchCopy = new Uint8ClampedArray(patchRgba);
  const maskCopy = new Uint8Array(patchMask);

  return new Promise((resolve) => {
    const timer = self.setTimeout(() => {
      if (pendingLamaRequests.delete(requestId)) {
        resolve(null);
      }
    }, 60_000);

    pendingLamaRequests.set(requestId, (result) => {
      self.clearTimeout(timer);
      resolve(result);
    });

    self.postMessage(
      {
        type: 'lama-request',
        requestId,
        patchBuffer: patchCopy.buffer,
        maskBuffer: maskCopy.buffer,
        patchWidth,
        patchHeight,
      } satisfies VideoWorkerOutboundMessage,
      { transfer: [patchCopy.buffer, maskCopy.buffer] }
    );
  });
}

self.onmessage = (event: MessageEvent<VideoWorkerInboundMessage>) => {
  const msg = event.data;
  if (msg.type === 'lama-response') {
    const resolve = pendingLamaRequests.get(msg.requestId);
    if (resolve) {
      pendingLamaRequests.delete(msg.requestId);
      resolve(msg.buffer ? new Uint8ClampedArray(msg.buffer) : null);
    }
    return;
  }
  if (msg.type === 'pause') {
    if (!paused && !canceled) {
      paused = true;
      pauseController.abort();
    }
    return;
  }
  if (msg.type === 'resume') {
    if (paused && !canceled) {
      paused = false;
      pauseController = new AbortController();
      if (resumeWaiter) {
        const resolve = resumeWaiter;
        resumeWaiter = null;
        resolve();
      }
    }
    return;
  }
  if (msg.type === 'cancel') {
    canceled = true;
    paused = false;
    clearPendingLamaRequests();
    if (resumeWaiter) {
      const resolve = resumeWaiter;
      resumeWaiter = null;
      resolve();
    }
    void activeConversion?.cancel();
    return;
  }
  if (msg.type === 'start') {
    void runWorkerJob(msg);
  }
};

async function runWorkerJob(msg: VideoWorkerStartMessage): Promise<void> {
  paused = false;
  canceled = false;
  pauseController = new AbortController();
  resumeWaiter = null;

  const { file, metadata, exportPlan, calibration, detection, trackDynamicCorner } = msg;

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const target = new BufferTarget();
    const outputFormat =
      exportPlan.targetFormat === 'webm'
        ? new WebMOutputFormat()
        : exportPlan.targetFormat === 'mov'
          ? new MovOutputFormat()
          : new Mp4OutputFormat({ fastStart: 'in-memory' });

    const output = new Output({
      format: outputFormat,
      target,
    });

    const resolvedBase = resolveMaskAndRegion(
      metadata.width,
      metadata.height,
      calibration,
      detection
    );

    let activeRegion = resolvedBase.region;
    const temporalProcessor = createVideoTemporalProcessor({
      mediaWidth: metadata.width,
      mediaHeight: metadata.height,
      calibration,
      detection,
      trackDynamicCorner,
      inpaintKeyframe:
        (calibration.reconstructionQuality ?? 'high') !== 'standard'
          ? requestLamaKeyframeFromHost
          : undefined,
    });

    const workCanvas = new OffscreenCanvas(metadata.width, metadata.height);
    const workCtx = workCanvas.getContext('2d', { willReadFrequently: true });
    if (!workCtx) {
      throw new Error('OffscreenCanvas 2D context is unavailable inside video worker.');
    }

    let processedFrames = 0;
    let totalProcessingTimeMs = 0;
    let lastProgressEmitMs = 0;
    const previewCapture: { frame: Uint8ClampedArray | null } = { frame: null };

    const qualityObj =
      exportPlan.quantizer !== undefined
        ? new Quality({
            quantizer: exportPlan.quantizer,
            bitrate: exportPlan.targetBitrateBps,
            bitrateMode: 'variable',
          })
        : new Quality({
            bitrate: exportPlan.targetBitrateBps,
            bitrateMode: 'variable',
          });

    // Omit frameRate override so Mediabunny preserves every original frame timestamp & duration 1:1
    const conversion = await Conversion.init({
      input,
      output,
      tracks: 'primary',
      copy: { mode: 'preferred' },
      showWarnings: false,
      video: {
        codec: exportPlan.targetVideoCodec,
        quality: qualityObj,
        forceTranscode: true,
        hardwareAcceleration: 'no-preference',
        process: async (sample: VideoSample) => {
          const frameStart = performance.now();
          workCtx.clearRect(0, 0, metadata.width, metadata.height);
          sample.draw(workCtx, 0, 0, metadata.width, metadata.height);

          const frameOut = await temporalProcessor.processFrame({
            frameIndex: processedFrames,
            readCropRgba: (x, y, w, h) =>
              new Uint8ClampedArray(workCtx.getImageData(x, y, w, h).data),
            writeCropRgba: (x, y, w, h, rgba) => {
              workCtx.putImageData(
                new ImageData(new Uint8ClampedArray(rgba), w, h),
                x,
                y
              );
            },
            readFullFrameRgba: () =>
              new Uint8ClampedArray(
                workCtx.getImageData(0, 0, metadata.width, metadata.height).data
              ),
          });
          activeRegion = frameOut.activeRegion;

          if (
            !previewCapture.frame &&
            sample.timestamp >= metadata.previewTimestamp - 0.05
          ) {
            previewCapture.frame = new Uint8ClampedArray(
              workCtx.getImageData(0, 0, metadata.width, metadata.height).data
            );
          }

          processedFrames++;
          totalProcessingTimeMs += performance.now() - frameStart;

          const now = performance.now();
          if (now - lastProgressEmitMs > 85 || processedFrames === 1) {
            lastProgressEmitMs = now;
            const remainingFrames = Math.max(0, metadata.estimatedTotalFrames - processedFrames);
            const avgMsPerFrame = totalProcessingTimeMs / Math.max(1, processedFrames);
            const processingFps = avgMsPerFrame > 0 ? 1000 / avgMsPerFrame : 0;
            const etaSeconds = processingFps > 0 ? remainingFrames / processingFps : null;

            self.postMessage({
              type: 'progress',
              progress: {
                progress: Math.min(
                  0.96,
                  processedFrames / Math.max(1, metadata.estimatedTotalFrames)
                ),
                processedFrames,
                estimatedTotalFrames: metadata.estimatedTotalFrames,
                remainingFrames,
                processedSeconds: sample.timestamp,
                totalSeconds: metadata.durationSeconds,
                processingFps: Number(processingFps.toFixed(1)),
                etaSeconds: etaSeconds !== null ? Math.round(etaSeconds) : null,
                activeRegion,
              },
            } satisfies VideoWorkerOutboundMessage);
          }

          return new VideoSample(workCanvas, {
            timestamp: sample.timestamp,
            duration: sample.duration,
          });
        },
      },
      audio: metadata.hasAudio ? {} : { discard: true },
    });

    activeConversion = conversion;

    if (!conversion.isValid) {
      throw new Error(
        `Video processing pipeline could not initialize: ${
          conversion.discardedTracks.map((d) => `${d.track.type}: ${d.reason}`).join(', ') ||
          'Incompatible tracks'
        }`
      );
    }

    conversion.onProgress = (prog, processedSeconds) => {
      self.postMessage({
        type: 'progress',
        progress: {
          progress: Math.min(0.98, prog),
          processedFrames,
          estimatedTotalFrames: metadata.estimatedTotalFrames,
          remainingFrames: Math.max(0, metadata.estimatedTotalFrames - processedFrames),
          processedSeconds,
          totalSeconds: metadata.durationSeconds,
          processingFps:
            totalProcessingTimeMs > 0
              ? Number(((processedFrames * 1000) / totalProcessingTimeMs).toFixed(1))
              : 0,
          etaSeconds: null,
          activeRegion,
        },
      } satisfies VideoWorkerOutboundMessage);
    };

    while (conversion.state !== 'done') {
      if (canceled) {
        throw new ConversionCanceledError('Video processing canceled by user.');
      }
      if (paused) {
        await new Promise<void>((resolve) => {
          resumeWaiter = resolve;
        });
        if (canceled) {
          throw new ConversionCanceledError('Video processing canceled by user.');
        }
      }
      await conversion.execute({ pauseSignal: pauseController.signal });
    }

    self.postMessage({ type: 'phase', phase: 'finalizing' } satisfies VideoWorkerOutboundMessage);

    const buffer = target.buffer;
    if (!buffer || buffer.byteLength === 0) {
      throw new Error('Video muxer produced an empty MP4/WebM buffer.');
    }

    const previewBuf: ArrayBuffer | null = previewCapture.frame
      ? new Uint8ClampedArray(previewCapture.frame).buffer
      : null;
    const transfer: Transferable[] = [buffer];
    if (previewBuf) transfer.push(previewBuf);

    self.postMessage(
      {
        type: 'done',
        buffer,
        totalFramesProcessed: processedFrames,
        activeRegion,
        capturedPreviewBuffer: previewBuf,
      } satisfies VideoWorkerOutboundMessage,
      { transfer }
    );
  } catch (err) {
    const isCanceled = err instanceof ConversionCanceledError || canceled;
    self.postMessage({
      type: 'error',
      message: err instanceof Error ? err.message : 'Video worker processing failed.',
      canceled: isCanceled,
    } satisfies VideoWorkerOutboundMessage);
  } finally {
    clearPendingLamaRequests();
    activeConversion = null;
    input.dispose();
  }
}
