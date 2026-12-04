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
  VideoSampleSink,
  WebMOutputFormat,
  canEncodeVideo,
  getFirstEncodableVideoCodec,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import {
  detectWatermarkAcrossFrames,
  resolveMaskAndRegion,
} from './reverseAlpha';
import {
  analyzeVideoTemporalSignature,
  createVideoTemporalProcessor,
} from './videoTemporal';
import { isAiWorkerSupported, runLamaInpaintContextPatch } from './lamaInpainter';
import { validateExportedVideoContainer } from './exportValidation';
import type {
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkRegion,
} from './types';
import type {
  VideoContainerPreference,
  VideoQualityPreference,
} from '@/lib/storage';
import { buildCleanedFilename } from '@/lib/utils';
import type {
  VideoWorkerInboundMessage,
  VideoWorkerOutboundMessage,
} from '@/workers/videoProcessor.worker';

export interface VideoCompatibilityReport {
  supported: boolean;
  webCodecsAvailable: boolean;
  offscreenCanvasAvailable: boolean;
  webWorkerAvailable: boolean;
  reasons: string[];
}

export interface VideoSourceMetadata {
  filename: string;
  fileSizeBytes: number;
  containerName: string;
  extension: string;
  width: number;
  height: number;
  codedWidth: number;
  codedHeight: number;
  rotation: number;
  aspectRatioLabel: string;
  durationSeconds: number;
  fps: number;
  frameRateIsConstant: boolean;
  estimatedTotalFrames: number;
  videoCodec: VideoCodec | null;
  videoCodecParam: string | null;
  videoBitrateBps: number;
  canDecodeVideo: boolean;
  colorSpace: {
    primaries: string | null;
    transfer: string | null;
    matrix: string | null;
    fullRange: boolean | null;
    isHdr: boolean;
    label: string;
  };
  hasAudio: boolean;
  audioCodec: AudioCodec | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  audioBitrateBps: number | null;
  previewTimestamp: number;
  previewFrameRgba: Uint8ClampedArray;
  previewImageUrl: string;
}

export interface VideoExportPlan {
  targetFormat: 'mp4' | 'mov' | 'webm';
  outputMimeType: string;
  outputExtension: string;
  targetVideoCodec: VideoCodec;
  codecPreserved: boolean;
  targetBitrateBps: number;
  attemptedLossless: boolean;
  quantizer: number | undefined;
  audioWillCopy: boolean;
  audioHandlingLabel: string;
  encodingProfileLabel: string;
  preExportNotices: string[];
}

export interface VideoProcessingProgress {
  progress: number;
  processedFrames: number;
  estimatedTotalFrames: number;
  remainingFrames: number;
  processedSeconds: number;
  totalSeconds: number;
  processingFps: number;
  etaSeconds: number | null;
  activeRegion: WatermarkRegion;
  latestCleanedPreviewUrl?: string;
}

export interface VideoInspectionComparison {
  originalFilename: string;
  outputFilename: string;
  originalSizeBytes: number;
  outputSizeBytes: number;
  originalFormat: string;
  outputFormat: string;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  dimensionsExactMatch: boolean;
  aspectRatioPreserved: boolean;
  originalFps: number;
  outputFps: number;
  originalDuration: number;
  outputDuration: number;
  originalBitrateBps: number;
  outputBitrateBps: number;
  originalVideoCodec: string;
  outputVideoCodec: string;
  originalColorLabel: string;
  outputColorLabel: string;
  hasAudioOriginal: boolean;
  hasAudioOutput: boolean;
  audioStreamCopied: boolean;
  audioSummary: string;
  audioSyncDeltaSeconds: number | null;
  audioSynced: boolean;
  verifiedLossless: boolean;
  losslessStatusLabel: string;
  outputFrameCount: number;
  monotonicTimestamps: boolean;
  outputVideoDecodable: boolean;
  warnings: string[];
}

export interface ProcessedVideoResult {
  blob: Blob;
  url: string;
  afterPreviewFrameRgba: Uint8ClampedArray;
  afterPreviewImageUrl: string;
  comparison: VideoInspectionComparison;
  appliedRegion: WatermarkRegion;
  totalFramesProcessed: number;
}

export interface VideoJobController {
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  isPaused: () => boolean;
}

const ACCEPTED_VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;

export function checkBrowserVideoCompatibility(): VideoCompatibilityReport {
  const webCodecsAvailable =
    typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';
  const offscreenCanvasAvailable = typeof OffscreenCanvas !== 'undefined';
  const webWorkerAvailable = typeof Worker !== 'undefined';

  const reasons: string[] = [];
  if (!webCodecsAvailable) {
    reasons.push(
      'WebCodecs API (VideoDecoder / VideoEncoder) is missing in this browser. Use Chrome 94+, Edge 94+, or another WebCodecs-enabled desktop browser.'
    );
  }
  if (!offscreenCanvasAvailable) {
    reasons.push(
      'OffscreenCanvas 2D is unavailable; worker acceleration is disabled and processing will fall back to main-thread canvas.'
    );
  }

  return {
    supported: webCodecsAvailable,
    webCodecsAvailable,
    offscreenCanvasAvailable,
    webWorkerAvailable,
    reasons,
  };
}

export function validateVideoFile(file: File): { valid: boolean; reason?: string } {
  const mime = file.type.toLowerCase();
  const isKnownMime =
    mime.startsWith('video/mp4') ||
    mime.startsWith('video/quicktime') ||
    mime.startsWith('video/webm');
  if (!isKnownMime && !ACCEPTED_VIDEO_EXT.test(file.name)) {
    return {
      valid: false,
      reason: `Unsupported video container "${file.name}". Supported containers: MP4, MOV, and WebM.`,
    };
  }
  if (file.size === 0) {
    return { valid: false, reason: 'Video file is empty (0 bytes).' };
  }
  return { valid: true };
}

function gcd(a: number, b: number): number {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  while (y !== 0) {
    const t = y;
    y = x % y;
    x = t;
  }
  return x || 1;
}

function formatAspectRatio(w: number, h: number): string {
  const g = gcd(w, h);
  return `${Math.round(w / g)}:${Math.round(h / g)}`;
}

function rgbaToPngDataUrl(rgba: Uint8ClampedArray, w: number, h: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return canvas.toDataURL('image/png');
}

function createWorkCanvas(w: number, h: number): {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D;
} {
  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(w, h)
      : document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) {
    throw new Error('Browser 2D Canvas rendering context is unavailable.');
  }
  return { canvas, ctx };
}

export async function inspectAndDetectVideo(
  file: File,
  preferredVariant: WatermarkCalibration['variantId'] = 'auto'
): Promise<{
  metadata: VideoSourceMetadata;
  detection: WatermarkDetectionResult;
}> {
  const compat = checkBrowserVideoCompatibility();
  if (!compat.supported) {
    throw new Error(compat.reasons[0] || 'WebCodecs is unavailable in this browser.');
  }

  const validation = validateVideoFile(file);
  if (!validation.valid) {
    throw new Error(validation.reason);
  }

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const format = await input.getFormat();
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error('No decodable video stream found inside this media container.');
    }

    const canDecode = await videoTrack.canDecode();
    const videoCodec = await videoTrack.getCodec();
    const videoCodecParam = await videoTrack.getCodecParameterString();

    if (!canDecode) {
      throw new Error(
        `Browser WebCodecs cannot decode this video codec (${
          videoCodecParam || videoCodec || 'unknown'
        }). Try Chrome/Edge desktop or transcode to H.264/VP9.`
      );
    }

    const audioTrack = await input.getPrimaryAudioTrack();
    const durationSeconds = Math.max(0.05, await videoTrack.computeDuration());
    const packetStats = await videoTrack.computePacketStats(2000);
    const fpsMetrics = await videoTrack.computeFrameRateMetrics({ targetPacketCount: 256 });
    const color = await videoTrack.getColorSpace();
    const isHdr = await videoTrack.hasHighDynamicRange();

    const width = await videoTrack.getDisplayWidth();
    const height = await videoTrack.getDisplayHeight();
    const codedWidth = await videoTrack.getCodedWidth();
    const codedHeight = await videoTrack.getCodedHeight();
    const rotation = await videoTrack.getRotation();
    const fps = Number((fpsMetrics.bestGuessFrameRate || packetStats.averagePacketRate || 30).toFixed(3));
    const estimatedTotalFrames =
      packetStats.packetCount > 0 && Math.abs(packetStats.packetCount / durationSeconds - fps) < 2
        ? packetStats.packetCount
        : Math.max(1, Math.round(durationSeconds * fps));

    const primaries = color.primaries ? String(color.primaries) : null;
    const transfer = color.transfer ? String(color.transfer) : null;
    const matrix = color.matrix ? String(color.matrix) : null;
    const colorLabel = isHdr
      ? `HDR (${primaries || 'bt2020'} / ${transfer || 'pq'})`
      : primaries
        ? `${primaries.toUpperCase()} / ${transfer || 'bt709'}`
        : 'Rec.709 / sRGB';

    let audioCodec: AudioCodec | null = null;
    let audioChannels: number | null = null;
    let audioSampleRate: number | null = null;
    let audioBitrateBps: number | null = null;
    if (audioTrack) {
      audioCodec = await audioTrack.getCodec();
      audioChannels = await audioTrack.getNumberOfChannels();
      audioSampleRate = await audioTrack.getSampleRate();
      audioBitrateBps = await audioTrack.getAverageBitrate();
    }

    const sink = new VideoSampleSink(videoTrack);
    const { ctx } = createWorkCanvas(width, height);
    const sampleFractions = durationSeconds > 0.6 ? [0.08, 0.25, 0.5, 0.75, 0.9] : [0.25, 0.5];
    const sampledFrames: Array<{ rgba: Uint8ClampedArray; width: number; height: number }> = [];
    let previewTimestamp = Math.min(durationSeconds * 0.25, durationSeconds * 0.5);
    let previewRgba: Uint8ClampedArray | null = null;

    for (let i = 0; i < sampleFractions.length; i++) {
      const ts = Math.max(0, Math.min(durationSeconds - 0.02, durationSeconds * sampleFractions[i]));
      const sample = await sink.getSample(ts);
      if (!sample) continue;
      try {
        ctx.clearRect(0, 0, width, height);
        sample.draw(ctx, 0, 0, width, height);
        const imgData = ctx.getImageData(0, 0, width, height);
        const rgba = new Uint8ClampedArray(imgData.data);
        sampledFrames.push({ rgba, width, height });
        if (i === 1 || !previewRgba) {
          previewRgba = rgba;
          previewTimestamp = sample.timestamp;
        }
      } finally {
        sample.close();
      }
    }

    if (sampledFrames.length === 0 || !previewRgba) {
      throw new Error('Unable to decode sample video frames from this file.');
    }

    let detection = detectWatermarkAcrossFrames(sampledFrames, preferredVariant);
    const baseCal: WatermarkCalibration = {
      variantId: preferredVariant,
      anchor: detection.candidates[0]?.corner ?? 'bottom-right',
      offsetX: 0,
      offsetY: 0,
      scale: detection.scale,
      alphaGain: detection.recommendedAlphaGain,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
    };
    const temporalSig = analyzeVideoTemporalSignature(sampledFrames, detection, baseCal);
    if (
      temporalSig.outlineOverrideDetection &&
      temporalSig.outlineOverrideDetection.confidence > detection.confidence
    ) {
      detection = temporalSig.outlineOverrideDetection;
    } else if (temporalSig.hasStrongOutline) {
      detection = {
        ...detection,
        region: temporalSig.refinedRegion,
        recommendedAlphaGain:
          temporalSig.refinedAlphaGain ?? detection.recommendedAlphaGain,
        detectionMode: 'bipolar-outline',
        reason: `${detection.reason} Temporal-mean scan verified persistent stroke/halo rim for V2 optical-flow & LaMa repair.`,
      };
    } else {
      detection = {
        ...detection,
        region: temporalSig.refinedRegion,
        recommendedAlphaGain:
          temporalSig.refinedAlphaGain ?? detection.recommendedAlphaGain,
      };
    }
    const previewImageUrl = rgbaToPngDataUrl(previewRgba, width, height);

    const extMatch = file.name.match(/\.([a-z0-9]+)$/i);
    const extension = extMatch ? extMatch[1].toLowerCase() : 'mp4';

    const metadata: VideoSourceMetadata = {
      filename: file.name,
      fileSizeBytes: file.size,
      containerName: format.name,
      extension,
      width,
      height,
      codedWidth,
      codedHeight,
      rotation,
      aspectRatioLabel: formatAspectRatio(width, height),
      durationSeconds,
      fps,
      frameRateIsConstant: fpsMetrics.frameRateIsConstant,
      estimatedTotalFrames,
      videoCodec,
      videoCodecParam,
      videoBitrateBps: Math.round(packetStats.averageBitrate || 8_000_000),
      canDecodeVideo: canDecode,
      colorSpace: {
        primaries,
        transfer,
        matrix,
        fullRange: color.fullRange ?? null,
        isHdr,
        label: colorLabel,
      },
      hasAudio: Boolean(audioTrack),
      audioCodec,
      audioChannels,
      audioSampleRate,
      audioBitrateBps,
      previewTimestamp,
      previewFrameRgba: previewRgba,
      previewImageUrl,
    };

    return { metadata, detection };
  } finally {
    input.dispose();
  }
}

export async function buildVideoExportPlan(
  meta: VideoSourceMetadata,
  qualityPref: VideoQualityPreference,
  containerPref: VideoContainerPreference,
  preserveAudioPassthrough: boolean
): Promise<VideoExportPlan> {
  const notices: string[] = [];

  let targetFormat: 'mp4' | 'mov' | 'webm';
  if (containerPref === 'webm' || (containerPref === 'preserve-or-mp4' && meta.extension === 'webm')) {
    targetFormat = 'webm';
  } else if (containerPref === 'preserve-or-mp4' && meta.extension === 'mov') {
    targetFormat = 'mov';
  } else {
    targetFormat = 'mp4';
  }

  const formatCodecs: Record<'mp4' | 'mov' | 'webm', VideoCodec[]> = {
    mp4: ['avc', 'hevc', 'vp9', 'av1'],
    mov: ['avc', 'hevc'],
    webm: ['vp9', 'av1', 'vp8'],
  };

  const pixelCount = meta.width * meta.height;
  const resolutionFloor =
    pixelCount >= 3840 * 2160
      ? 45_000_000
      : pixelCount >= 1920 * 1080
        ? 18_000_000
        : pixelCount >= 1280 * 720
          ? 10_000_000
          : 6_000_000;

  const targetBitrateBps =
    qualityPref === 'match-source'
      ? Math.max(meta.videoBitrateBps, Math.round(resolutionFloor * 0.75))
      : Math.max(Math.round(meta.videoBitrateBps * 1.4), resolutionFloor);

  const allowedCodecs = formatCodecs[targetFormat];
  let targetVideoCodec: VideoCodec | null = null;

  if (meta.videoCodec && allowedCodecs.includes(meta.videoCodec)) {
    const canPreserveCodec = await canEncodeVideo(meta.videoCodec, {
      width: meta.width,
      height: meta.height,
      bitrate: targetBitrateBps,
      frameRate: meta.fps,
    });
    if (canPreserveCodec) {
      targetVideoCodec = meta.videoCodec;
    }
  }

  if (!targetVideoCodec) {
    targetVideoCodec = await getFirstEncodableVideoCodec(allowedCodecs, {
      width: meta.width,
      height: meta.height,
      bitrate: targetBitrateBps,
      frameRate: meta.fps,
    });
  }

  if (!targetVideoCodec && targetFormat === 'mov') {
    targetFormat = 'mp4';
    targetVideoCodec = await getFirstEncodableVideoCodec(formatCodecs.mp4, {
      width: meta.width,
      height: meta.height,
      bitrate: targetBitrateBps,
      frameRate: meta.fps,
    });
    notices.push('MOV container lacked a supported WebCodecs video encoder; switching container to MP4.');
  }

  if (!targetVideoCodec) {
    throw new Error(
      `This browser does not expose a compatible WebCodecs video encoder for ${meta.width}x${meta.height} ${targetFormat.toUpperCase()}.`
    );
  }

  const codecPreserved = targetVideoCodec === meta.videoCodec;
  if (!codecPreserved) {
    notices.push(
      `Original codec (${meta.videoCodec || 'unknown'}) cannot be encoded by this browser's WebCodecs; video will encode as ${targetVideoCodec.toUpperCase()} at ${(
        targetBitrateBps / 1_000_000
      ).toFixed(1)} Mbps.`
    );
  }

  let attemptedLossless = false;
  let quantizer: number | undefined;
  let encodingProfileLabel = `Visually Lossless Master (${targetVideoCodec.toUpperCase()} @ ${(
    targetBitrateBps / 1_000_000
  ).toFixed(1)} Mbps)`;

  if (qualityPref === 'lossless-if-supported') {
    if (targetVideoCodec === 'vp9' || targetVideoCodec === 'av1') {
      const supportsLosslessQ = await canEncodeVideo(targetVideoCodec, {
        width: meta.width,
        height: meta.height,
        quality: new Quality({ quantizer: 0, bitrate: targetBitrateBps }),
        frameRate: meta.fps,
      });
      if (supportsLosslessQ) {
        attemptedLossless = true;
        quantizer = 0;
        encodingProfileLabel = `Quantizer Q=0 Lossless Attempt (${targetVideoCodec.toUpperCase()}) — post-export verification enabled`;
      }
    }
    if (!attemptedLossless) {
      notices.push(
        `Bit-exact lossless ${targetVideoCodec.toUpperCase()} encoding is not exposed by browser WebCodecs; using Visually Lossless High-Bitrate profile (${(
          targetBitrateBps / 1_000_000
        ).toFixed(1)} Mbps, ≥ source bitrate).`
      );
    }
  }

  const mp4AudioCompatible = new Set<AudioCodec>(['aac', 'mp3', 'opus', 'flac', 'ac3', 'eac3']);
  const webmAudioCompatible = new Set<AudioCodec>(['opus', 'vorbis']);
  let audioWillCopy = false;
  let audioHandlingLabel = 'No audio track in source';

  if (meta.hasAudio) {
    const canCopy =
      preserveAudioPassthrough &&
      meta.audioCodec !== null &&
      (targetFormat === 'webm'
        ? webmAudioCompatible.has(meta.audioCodec)
        : mp4AudioCompatible.has(meta.audioCodec));

    if (canCopy) {
      audioWillCopy = true;
      audioHandlingLabel = `Direct Stream Copy (${meta.audioCodec?.toUpperCase()} ${
        meta.audioSampleRate ? `${Math.round(meta.audioSampleRate / 1000)} kHz` : ''
      } — zero re-encoding)`;
    } else {
      audioWillCopy = false;
      audioHandlingLabel = `Audio Transcode (${meta.audioCodec?.toUpperCase() || 'source'} → ${
        targetFormat === 'webm' ? 'OPUS' : 'AAC'
      } high quality)`;
      notices.push(
        `Source audio codec (${meta.audioCodec || 'unknown'}) cannot be copied directly into ${targetFormat.toUpperCase()}; audio will be transcoded at high quality.`
      );
    }
  }

  return {
    targetFormat,
    outputMimeType:
      targetFormat === 'webm'
        ? 'video/webm'
        : targetFormat === 'mov'
          ? 'video/quicktime'
          : 'video/mp4',
    outputExtension: targetFormat,
    targetVideoCodec,
    codecPreserved,
    targetBitrateBps,
    attemptedLossless,
    quantizer,
    audioWillCopy,
    audioHandlingLabel,
    encodingProfileLabel,
    preExportNotices: notices,
  };
}

async function runMainThreadFallback(
  file: File,
  metadata: VideoSourceMetadata,
  exportPlan: VideoExportPlan,
  calibration: WatermarkCalibration,
  detection: WatermarkDetectionResult,
  options: {
    trackDynamicCorner?: boolean;
    onProgress?: (progress: VideoProcessingProgress) => void;
    onPhase?: (phase: 'finalizing') => void;
    onControllerReady?: (controller: VideoJobController) => void;
  }
): Promise<{
  buffer: ArrayBuffer;
  totalFramesProcessed: number;
  activeRegion: WatermarkRegion;
  capturedPreviewFrame: Uint8ClampedArray | null;
}> {
  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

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
  const { canvas: workCanvas, ctx: workCtx } = createWorkCanvas(metadata.width, metadata.height);

  const temporalProcessor = createVideoTemporalProcessor({
    mediaWidth: metadata.width,
    mediaHeight: metadata.height,
    calibration,
    detection,
    trackDynamicCorner: options.trackDynamicCorner,
    inpaintKeyframe:
      (calibration.reconstructionQuality ?? 'high') !== 'standard' && isAiWorkerSupported()
        ? async (patchRgba, patchMask, patchWidth, patchHeight) => {
            try {
              const res = await runLamaInpaintContextPatch(
                patchRgba,
                patchMask,
                patchWidth,
                patchHeight
              );
              return res.rgba;
            } catch {
              return null;
            }
          }
        : undefined,
  });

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
        if (options.onProgress && (now - lastProgressEmitMs > 90 || processedFrames === 1)) {
          lastProgressEmitMs = now;
          const remainingFrames = Math.max(0, metadata.estimatedTotalFrames - processedFrames);
          const avgMsPerFrame = totalProcessingTimeMs / Math.max(1, processedFrames);
          const processingFps = avgMsPerFrame > 0 ? 1000 / avgMsPerFrame : 0;
          const etaSeconds = processingFps > 0 ? remainingFrames / processingFps : null;

          options.onProgress({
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
          });
        }

        return new VideoSample(workCanvas, {
          timestamp: sample.timestamp,
          duration: sample.duration,
        });
      },
    },
    audio: metadata.hasAudio ? {} : { discard: true },
  });

  if (!conversion.isValid) {
    input.dispose();
    throw new Error(
      `Video processing pipeline could not initialize: ${
        conversion.discardedTracks.map((d) => `${d.track.type}: ${d.reason}`).join(', ') ||
        'Incompatible tracks'
      }`
    );
  }

  let paused = false;
  let canceled = false;
  let pauseController = new AbortController();
  let resumeWaiter: (() => void) | null = null;

  const controller: VideoJobController = {
    pause: () => {
      if (!paused && !canceled) {
        paused = true;
        pauseController.abort();
      }
    },
    resume: () => {
      if (paused && !canceled) {
        paused = false;
        pauseController = new AbortController();
        if (resumeWaiter) {
          const resolve = resumeWaiter;
          resumeWaiter = null;
          resolve();
        }
      }
    },
    cancel: () => {
      canceled = true;
      paused = false;
      if (resumeWaiter) {
        const resolve = resumeWaiter;
        resumeWaiter = null;
        resolve();
      }
      void conversion.cancel();
    },
    isPaused: () => paused,
  };

  options.onControllerReady?.(controller);

  conversion.onProgress = (prog, processedSeconds) => {
    options.onProgress?.({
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
    });
  };

  try {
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
  } finally {
    input.dispose();
  }

  options.onPhase?.('finalizing');
  const buffer = target.buffer;
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('Video muxer produced an empty buffer.');
  }
  return {
    buffer,
    totalFramesProcessed: processedFrames,
    activeRegion,
    capturedPreviewFrame: previewCapture.frame,
  };
}

function runWorkerPipeline(
  file: File,
  metadata: VideoSourceMetadata,
  exportPlan: VideoExportPlan,
  calibration: WatermarkCalibration,
  detection: WatermarkDetectionResult,
  options: {
    trackDynamicCorner?: boolean;
    onProgress?: (progress: VideoProcessingProgress) => void;
    onPhase?: (phase: 'finalizing') => void;
    onControllerReady?: (controller: VideoJobController) => void;
  }
): Promise<{
  buffer: ArrayBuffer;
  totalFramesProcessed: number;
  activeRegion: WatermarkRegion;
  capturedPreviewFrame: Uint8ClampedArray | null;
}> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../workers/videoProcessor.worker.ts', import.meta.url),
      { type: 'module' }
    );

    let paused = false;
    const controller: VideoJobController = {
      pause: () => {
        paused = true;
        worker.postMessage({ type: 'pause' } satisfies VideoWorkerInboundMessage);
      },
      resume: () => {
        paused = false;
        worker.postMessage({ type: 'resume' } satisfies VideoWorkerInboundMessage);
      },
      cancel: () => {
        paused = false;
        worker.postMessage({ type: 'cancel' } satisfies VideoWorkerInboundMessage);
      },
      isPaused: () => paused,
    };

    options.onControllerReady?.(controller);

    worker.onmessage = (ev: MessageEvent<VideoWorkerOutboundMessage>) => {
      const msg = ev.data;
      if (msg.type === 'lama-request') {
        const patchRgba = new Uint8ClampedArray(msg.patchBuffer);
        const patchMask = new Uint8Array(msg.maskBuffer);
        void (async () => {
          try {
            const res = await runLamaInpaintContextPatch(
              patchRgba,
              patchMask,
              msg.patchWidth,
              msg.patchHeight
            );
            const copy = new Uint8ClampedArray(res.rgba);
            worker.postMessage(
              {
                type: 'lama-response',
                requestId: msg.requestId,
                buffer: copy.buffer,
              } satisfies VideoWorkerInboundMessage,
              { transfer: [copy.buffer] }
            );
          } catch (err) {
            worker.postMessage({
              type: 'lama-response',
              requestId: msg.requestId,
              error: err instanceof Error ? err.message : 'LaMa keyframe inference failed',
            } satisfies VideoWorkerInboundMessage);
          }
        })();
        return;
      }
      if (msg.type === 'progress') {
        options.onProgress?.(msg.progress);
      } else if (msg.type === 'phase') {
        options.onPhase?.(msg.phase);
      } else if (msg.type === 'done') {
        worker.terminate();
        resolve({
          buffer: msg.buffer,
          totalFramesProcessed: msg.totalFramesProcessed,
          activeRegion: msg.activeRegion,
          capturedPreviewFrame: msg.capturedPreviewBuffer
            ? new Uint8ClampedArray(msg.capturedPreviewBuffer)
            : null,
        });
      } else if (msg.type === 'error') {
        worker.terminate();
        reject(
          msg.canceled
            ? new ConversionCanceledError(msg.message)
            : new Error(msg.message)
        );
      }
    };

    worker.onerror = (err) => {
      worker.terminate();
      reject(new Error(err.message || 'Video processing worker crashed.'));
    };

    worker.postMessage({
      type: 'start',
      file,
      metadata: {
        width: metadata.width,
        height: metadata.height,
        durationSeconds: metadata.durationSeconds,
        estimatedTotalFrames: metadata.estimatedTotalFrames,
        hasAudio: metadata.hasAudio,
        previewTimestamp: metadata.previewTimestamp,
      },
      exportPlan,
      calibration,
      detection,
      trackDynamicCorner: Boolean(options.trackDynamicCorner),
    } satisfies VideoWorkerInboundMessage);
  });
}

export async function processVideoFile(
  file: File,
  metadata: VideoSourceMetadata,
  exportPlan: VideoExportPlan,
  calibration: WatermarkCalibration,
  detection: WatermarkDetectionResult,
  options: {
    trackDynamicCorner?: boolean;
    onProgress?: (progress: VideoProcessingProgress) => void;
    onPhase?: (phase: 'finalizing') => void;
    onControllerReady?: (controller: VideoJobController) => void;
  } = {}
): Promise<ProcessedVideoResult> {
  if (
    detection.status === 'unsupported-or-not-found' &&
    calibration.variantId === 'auto' &&
    !calibration.forceApply
  ) {
    throw new Error(
      'No supported Flow Omni / Veo watermark was automatically verified in this video. Adjust Manual Calibration or enable Force Calibrated Reconstruction to proceed.'
    );
  }

  const compat = checkBrowserVideoCompatibility();
  if (!compat.supported) {
    throw new Error(compat.reasons[0] || 'WebCodecs is unsupported in this browser.');
  }

  const canUseWorker = compat.webWorkerAvailable && compat.offscreenCanvasAvailable;
  const pipelineOut = canUseWorker
    ? await runWorkerPipeline(file, metadata, exportPlan, calibration, detection, options)
    : await runMainThreadFallback(file, metadata, exportPlan, calibration, detection, options);

  options.onPhase?.('finalizing');

  if (!pipelineOut.buffer || pipelineOut.buffer.byteLength === 0) {
    throw new Error('Video export failed: finalized buffer is empty (0 bytes).');
  }

  const blob = new Blob([pipelineOut.buffer], { type: exportPlan.outputMimeType });
  if (blob.size === 0) {
    throw new Error('Video export failed: generated MP4/WebM Blob is empty.');
  }

  const outputFilename = buildCleanedFilename(file.name, exportPlan.outputExtension);

  const val = await validateExportedVideoContainer({
    blob,
    expectedWidth: metadata.width,
    expectedHeight: metadata.height,
    expectedFps: metadata.fps,
    expectedDurationSeconds: metadata.durationSeconds,
    expectedFrameCount: pipelineOut.totalFramesProcessed,
    expectedHasAudio: metadata.hasAudio,
    expectedAudioCodec: metadata.audioCodec,
    attemptedLossless: exportPlan.attemptedLossless,
    previewTimestamp: metadata.previewTimestamp,
    capturedPreviewFrame: pipelineOut.capturedPreviewFrame,
  });

  const afterPreviewImageUrl = rgbaToPngDataUrl(
    val.afterPreviewFrameRgba,
    val.width,
    val.height
  );

  const outputColorLabel = val.isHdr
    ? `HDR (${val.colorPrimaries || 'bt2020'} / ${val.colorTransfer || 'pq'})`
    : val.colorPrimaries
      ? `${val.colorPrimaries.toUpperCase()} / ${val.colorTransfer || 'bt709'}`
      : metadata.colorSpace.label;

  const audioPreservedAsCopy =
    val.hasAudio &&
    exportPlan.audioWillCopy &&
    val.audioCodec === metadata.audioCodec;

  const warnings: string[] = [];
  if (!exportPlan.codecPreserved) {
    warnings.push(
      `Video re-encoded to ${(val.videoCodec || exportPlan.targetVideoCodec).toUpperCase()} because original codec (${metadata.videoCodec || 'unknown'}) could not be encoded in this browser.`
    );
  }
  if (!val.verifiedLossless) {
    warnings.push(
      exportPlan.attemptedLossless
        ? 'Bit-exact lossless output could not be verified; exported using High-Quality Visually Lossless encoding without false lossless labeling.'
        : 'High-Quality Visually Lossless encoding profile used (browser WebCodecs encoder bitrate >= source).'
    );
  }
  if (metadata.hasAudio && !audioPreservedAsCopy) {
    warnings.push(
      `Audio stream was transcoded to ${val.audioCodec?.toUpperCase() || 'AAC'} for container compatibility.`
    );
  }
  if (val.hasAudio && !val.audioSynced && val.audioSyncDeltaSeconds !== null) {
    warnings.push(
      `Audio/video stream duration delta measured at ${val.audioSyncDeltaSeconds}s.`
    );
  }

  const url = URL.createObjectURL(blob);

  const comparison: VideoInspectionComparison = {
    originalFilename: file.name,
    outputFilename,
    originalSizeBytes: file.size,
    outputSizeBytes: blob.size,
    originalFormat: metadata.containerName,
    outputFormat: val.formatName,
    originalWidth: metadata.width,
    originalHeight: metadata.height,
    outputWidth: val.width,
    outputHeight: val.height,
    dimensionsExactMatch: val.width === metadata.width && val.height === metadata.height,
    aspectRatioPreserved: val.aspectRatioPreserved,
    originalFps: metadata.fps,
    outputFps: val.fps,
    originalDuration: Number(metadata.durationSeconds.toFixed(2)),
    outputDuration: Number(val.durationSeconds.toFixed(2)),
    originalBitrateBps: metadata.videoBitrateBps,
    outputBitrateBps: val.averageBitrateBps || exportPlan.targetBitrateBps,
    originalVideoCodec: (metadata.videoCodec || 'unknown').toUpperCase(),
    outputVideoCodec: (val.videoCodec || exportPlan.targetVideoCodec).toUpperCase(),
    originalColorLabel: metadata.colorSpace.label,
    outputColorLabel,
    hasAudioOriginal: metadata.hasAudio,
    hasAudioOutput: val.hasAudio,
    audioStreamCopied: audioPreservedAsCopy,
    audioSummary: !metadata.hasAudio
      ? 'No audio stream'
      : audioPreservedAsCopy
        ? `Direct Stream Copy (${val.audioCodec?.toUpperCase()})`
        : `Transcoded (${val.audioCodec?.toUpperCase() || 'AAC'})`,
    audioSyncDeltaSeconds: val.audioSyncDeltaSeconds,
    audioSynced: val.audioSynced,
    verifiedLossless: val.verifiedLossless,
    losslessStatusLabel: val.verifiedLossless
      ? 'Verified Bit-Exact Lossless'
      : 'High-Quality Visually Lossless Re-encode',
    outputFrameCount: val.packetCount || pipelineOut.totalFramesProcessed,
    monotonicTimestamps: val.monotonicTimestamps,
    outputVideoDecodable: val.videoDecodable && val.playerPlayable,
    warnings,
  };

  return {
    blob,
    url,
    afterPreviewFrameRgba: val.afterPreviewFrameRgba,
    afterPreviewImageUrl,
    comparison,
    appliedRegion: pipelineOut.activeRegion,
    totalFramesProcessed: pipelineOut.totalFramesProcessed,
  };
}
