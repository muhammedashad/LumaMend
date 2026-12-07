import {
  ALL_FORMATS,
  BlobSource,
  Input,
  VideoSampleSink,
  canEncodeVideo,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import {
  alignEvenDimensions,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from './capabilities';
import { EXPORT_QUALITY_TIERS, type ExportQualityTier } from './imageCodec';

export interface EnhancedVideoSourceInfo {
  filename: string;
  fileSizeBytes: number;
  containerName: string;
  extension: string;
  width: number;
  height: number;
  aspectRatioLabel: string;
  durationSeconds: number;
  fps: number;
  estimatedTotalFrames: number;
  videoCodec: VideoCodec | null;
  videoBitrateBps: number;
  colorLabel: string;
  hasAudio: boolean;
  audioCodec: AudioCodec | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  audioBitrateBps: number | null;
  previewTimestamp: number;
  previewImageUrl: string;
  previewFrameRgba: Uint8ClampedArray;
}

export type AudioHandlingMode = 'copy' | 'transcode' | 'mute';

export interface VideoEncodingPlan {
  codecChoice: VideoEncoderChoice;
  targetFormat: 'mp4' | 'webm' | 'mov';
  outputMimeType: string;
  outputExtension: string;
  mediabunnyCodec: VideoCodec;
  targetWidth: number;
  targetHeight: number;
  targetFps: number;
  preserveSourceFps: boolean;
  rateControlMode: 'quantizer' | 'bitrate';
  quantizer: number | undefined;
  targetVideoBitrateBps: number;
  audioMode: AudioHandlingMode;
  targetAudioBitrateBps: number;
  estimatedOutputBytes: number;
  notices: string[];
}

export type VideoStageKey =
  | 'loading-model'
  | 'decoding'
  | 'ai-upscaling'
  | 'encoding'
  | 'muxing-audio'
  | 'finalizing';

export interface VideoStageTimings {
  modelInitMs: number;
  modelWarmupMs: number;
  decodeMs: number;
  aiInferenceMs: number;
  frameTransferMs: number;
  encodeMs: number;
  audioMuxMs: number;
  validationMs: number;
  totalMs: number;
  peakHeapMb?: number;
  provider: 'webgpu' | 'wasm' | 'direct' | 'unavailable';
  hardwareVideoEncoder: boolean;
}

export interface EnhancedVideoProgress {
  progress: number;
  processedFrames: number;
  estimatedTotalFrames: number;
  remainingFrames: number;
  processingFps: number;
  etaSeconds: number | null;
  stageLabel: string;
  stageKey?: VideoStageKey;
  executionProvider?: 'webgpu' | 'wasm' | 'direct' | 'unavailable';
  hardwareVideoEncoder?: boolean;
  timings?: Partial<VideoStageTimings>;
}

const ACCEPTED_VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;

export function validateEnhancedVideoFile(file: File): { valid: boolean; reason?: string } {
  const mime = file.type.toLowerCase();
  const known =
    mime.startsWith('video/mp4') ||
    mime.startsWith('video/webm') ||
    mime.startsWith('video/quicktime');
  if (!known && !ACCEPTED_VIDEO_EXT.test(file.name)) {
    return {
      valid: false,
      reason: `Unsupported video "${file.name}". Supported inputs: MP4, WebM, MOV.`,
    };
  }
  if (file.size <= 0) {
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

export function codecChoiceToMediabunny(choice: VideoEncoderChoice): {
  codec: VideoCodec;
  container: 'mp4' | 'webm';
} {
  switch (choice) {
    case 'h265':
      return { codec: 'hevc', container: 'mp4' };
    case 'av1':
      return { codec: 'av1', container: 'mp4' };
    case 'vp9':
      return { codec: 'vp9', container: 'webm' };
    default:
      return { codec: 'avc', container: 'mp4' };
  }
}

export async function inspectVideoForEnhancement(file: File): Promise<EnhancedVideoSourceInfo> {
  const valid = validateEnhancedVideoFile(file);
  if (!valid.valid) throw new Error(valid.reason);

  if (typeof VideoDecoder === 'undefined' || typeof VideoEncoder === 'undefined') {
    throw new Error('Browser WebCodecs API is required for local video processing.');
  }

  const input = new Input({
    source: new BlobSource(file),
    formats: ALL_FORMATS,
  });

  try {
    const format = await input.getFormat();
    const videoTrack = await input.getPrimaryVideoTrack();
    if (!videoTrack) {
      throw new Error('No primary video stream detected inside this container.');
    }
    const canDecode = await videoTrack.canDecode();
    const videoCodec = await videoTrack.getCodec();
    if (!canDecode) {
      throw new Error(
        `Browser WebCodecs cannot decode codec "${videoCodec || 'unknown'}" in "${file.name}".`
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
    const fps = Number(
      (fpsMetrics.bestGuessFrameRate || packetStats.averagePacketRate || 30).toFixed(3)
    );
    const estimatedTotalFrames =
      packetStats.packetCount > 0 && Math.abs(packetStats.packetCount / durationSeconds - fps) < 2
        ? packetStats.packetCount
        : Math.max(1, Math.round(durationSeconds * fps));

    const primaries = color.primaries ? String(color.primaries) : null;
    const transfer = color.transfer ? String(color.transfer) : null;
    const colorLabel = isHdr
      ? `HDR (${primaries || 'bt2020'})`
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
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Browser 2D Canvas unavailable for preview inspection.');

    const sampleTs = Math.min(durationSeconds * 0.25, Math.max(0, durationSeconds - 0.05));
    const sample = (await sink.getSample(sampleTs)) ?? (await sink.getSample(0));
    if (!sample) throw new Error('Unable to decode video frame for inspection.');

    let previewRgba: Uint8ClampedArray;
    let previewTimestamp = 0;
    try {
      ctx.clearRect(0, 0, width, height);
      sample.draw(ctx, 0, 0, width, height);
      previewRgba = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
      previewTimestamp = sample.timestamp;
    } finally {
      sample.close();
    }

    const previewImageUrl = canvas.toDataURL('image/png');
    const g = gcd(width, height);
    const extMatch = file.name.match(/\.([a-z0-9]+)$/i);

    return {
      filename: file.name,
      fileSizeBytes: file.size,
      containerName: format.name,
      extension: extMatch ? extMatch[1].toLowerCase() : 'mp4',
      width,
      height,
      aspectRatioLabel: `${Math.round(width / g)}:${Math.round(height / g)}`,
      durationSeconds,
      fps,
      estimatedTotalFrames,
      videoCodec,
      videoBitrateBps: Math.round(packetStats.averageBitrate || 6_000_000),
      colorLabel,
      hasAudio: Boolean(audioTrack),
      audioCodec,
      audioChannels,
      audioSampleRate,
      audioBitrateBps,
      previewTimestamp,
      previewImageUrl,
      previewFrameRgba: previewRgba,
    };
  } finally {
    input.dispose();
  }
}

export type VideoResolutionPreset =
  | 'original'
  | '2x'
  | '4x'
  | '2160p'
  | '1440p'
  | '1080p'
  | '720p'
  | '480p';

export function resolveAspectPreservedVideoSize(
  srcW: number,
  srcH: number,
  preset: VideoResolutionPreset
): { width: number; height: number } {
  if (preset === 'original') {
    return alignEvenDimensions(srcW, srcH);
  }
  if (preset === '2x') {
    return alignEvenDimensions(srcW * 2, srcH * 2);
  }
  if (preset === '4x') {
    return alignEvenDimensions(srcW * 4, srcH * 4);
  }

  const targetShortEdge =
    preset === '2160p'
      ? 2160
      : preset === '1440p'
        ? 1440
        : preset === '1080p'
          ? 1080
          : preset === '720p'
            ? 720
            : 480;

  const isLandscape = srcW >= srcH;
  if (isLandscape) {
    const height = targetShortEdge;
    const width = (srcW / Math.max(1, srcH)) * height;
    return alignEvenDimensions(width, height);
  } else {
    const width = targetShortEdge;
    const height = (srcH / Math.max(1, srcW)) * width;
    return alignEvenDimensions(width, height);
  }
}

export async function buildEnhancedVideoPlan(params: {
  meta: EnhancedVideoSourceInfo;
  codecChoice: VideoEncoderChoice;
  qualityTier: ExportQualityTier;
  targetWidth: number;
  targetHeight: number;
  preserveSourceFps: boolean;
  explicitFps?: number;
  rateMode: 'constant-quality' | 'target-size';
  targetFileSizeBytes?: number;
  audioMode: AudioHandlingMode;
  audioBitrateKbps: number;
  capabilities: HardwareCapabilityProfile;
}): Promise<VideoEncodingPlan> {
  const {
    meta,
    qualityTier,
    targetWidth,
    targetHeight,
    preserveSourceFps,
    explicitFps,
    rateMode,
    targetFileSizeBytes,
    audioMode,
    audioBitrateKbps,
    capabilities,
  } = params;

  const notices: string[] = [];
  let choice = params.codecChoice;
  let { codec, container } = codecChoiceToMediabunny(choice);

  const tierSpec = EXPORT_QUALITY_TIERS[qualityTier];
  const targetFps = preserveSourceFps ? meta.fps : explicitFps || meta.fps;

  // Compute perceptual base video bitrate for target dimensions & FPS
  const pixels = targetWidth * targetHeight;
  const codecEfficiency =
    choice === 'av1' ? 0.65 : choice === 'h265' ? 0.72 : choice === 'vp9' ? 0.78 : 1.0;
  const baseline1080p30Bps = 7_500_000;
  const scaledBaseBps = Math.round(
    baseline1080p30Bps *
      (pixels / (1920 * 1080)) *
      Math.max(0.5, targetFps / 30) *
      tierSpec.videoBppMultiplier *
      codecEfficiency
  );

  // Verify encoder support at exact targetWidth x targetHeight, fallback cleanly if browser refuses
  const probeOk = await canEncodeVideo(codec, {
    width: targetWidth,
    height: targetHeight,
    bitrate: Math.max(400_000, scaledBaseBps),
    frameRate: targetFps,
  });

  if (!probeOk) {
    const fallbacks: VideoEncoderChoice[] = ['h264', 'vp9', 'h265', 'av1'];
    let found: VideoEncoderChoice | null = null;
    for (const alt of fallbacks) {
      if (alt === choice) continue;
      const altMapped = codecChoiceToMediabunny(alt);
      const ok = await canEncodeVideo(altMapped.codec, {
        width: targetWidth,
        height: targetHeight,
        bitrate: Math.max(400_000, scaledBaseBps),
        frameRate: targetFps,
      });
      if (ok) {
        found = alt;
        break;
      }
    }
    if (!found) {
      throw new Error(
        `This browser's WebCodecs VideoEncoder cannot encode ${targetWidth}×${targetHeight} video.`
      );
    }
    notices.push(
      `${choice.toUpperCase()} is unsupported at ${targetWidth}×${targetHeight} in this browser; automatically switched to ${found.toUpperCase()}.`
    );
    choice = found;
    const mapped = codecChoiceToMediabunny(found);
    codec = mapped.codec;
    container = mapped.container;
  }

  // Audio compatibility & bitrate budget
  let effectiveAudioMode = audioMode;
  const mp4AudioOk = new Set<AudioCodec>(['aac', 'mp3', 'opus', 'flac', 'ac3', 'eac3']);
  const webmAudioOk = new Set<AudioCodec>(['opus', 'vorbis']);
  if (!meta.hasAudio) {
    effectiveAudioMode = 'mute';
  } else if (audioMode === 'copy') {
    const canCopy =
      meta.audioCodec !== null &&
      (container === 'webm'
        ? webmAudioOk.has(meta.audioCodec)
        : mp4AudioOk.has(meta.audioCodec));
    if (!canCopy) {
      effectiveAudioMode = 'transcode';
      notices.push(
        `Source audio (${meta.audioCodec || 'unknown'}) requires transcoding for ${container.toUpperCase()} container compatibility.`
      );
    }
  }

  const targetAudioBitrateBps =
    effectiveAudioMode === 'mute'
      ? 0
      : effectiveAudioMode === 'copy'
        ? meta.audioBitrateBps || 128_000
        : Math.max(64_000, audioBitrateKbps * 1000);

  let targetVideoBitrateBps = Math.max(350_000, scaledBaseBps);
  let rateControlMode: 'quantizer' | 'bitrate' = 'bitrate';
  let quantizer: number | undefined;

  if (rateMode === 'target-size' && targetFileSizeBytes && targetFileSizeBytes > 0) {
    const minQualityFloorBps = Math.max(
      250_000,
      Math.round(pixels * targetFps * 0.025 * codecEfficiency)
    );
    const totalBitsBudget = targetFileSizeBytes * 8 * 0.96;
    const audioBits = targetAudioBitrateBps * meta.durationSeconds;
    const rawVideoBps = Math.round((totalBitsBudget - audioBits) / meta.durationSeconds);

    if (rawVideoBps < minQualityFloorBps) {
      targetVideoBitrateBps = minQualityFloorBps;
      notices.push(
        `Requested target size would drop video bitrate below the ${Math.round(
          minQualityFloorBps / 1000
        )} kbps quality floor for ${targetWidth}×${targetHeight}. Clamped to prevent severe block artifacts — select a smaller resolution preset if a smaller file is required.`
      );
    } else {
      targetVideoBitrateBps = rawVideoBps;
    }
    rateControlMode = 'bitrate';
  } else {
    const cap = capabilities.videoCodecs[choice];
    if (cap?.supportsQuantizer && (codec === 'vp9' || codec === 'av1')) {
      rateControlMode = 'quantizer';
      quantizer = tierSpec.videoQuantizer;
    }
  }

  const estimatedOutputBytes = Math.round(
    ((targetVideoBitrateBps + targetAudioBitrateBps) / 8) * meta.durationSeconds * 1.02
  );

  return {
    codecChoice: choice,
    targetFormat: container,
    outputMimeType: container === 'webm' ? 'video/webm' : 'video/mp4',
    outputExtension: container,
    mediabunnyCodec: codec,
    targetWidth,
    targetHeight,
    targetFps,
    preserveSourceFps,
    rateControlMode,
    quantizer,
    targetVideoBitrateBps,
    audioMode: effectiveAudioMode,
    targetAudioBitrateBps,
    estimatedOutputBytes,
    notices,
  };
}

/**
 * Temporal consistency post-processor for AI-upscaled video frames.
 * Detects scene cuts (zero ghosting) and suppresses static-texture neural shimmer/flicker
 * via motion-adaptive temporal filtering while leaving fast motion completely crisp.
 */
export class TemporalConsistencyStabilizer {
  private prevSrcRgba: Uint8ClampedArray | null = null;
  private prevOutRgba: Uint8ClampedArray | null = null;
  private width = 0;
  private height = 0;
  public sceneCuts = 0;
  public stabilizedFrames = 0;
  public flickerReductionSum = 0;

  reset(): void {
    this.prevSrcRgba = null;
    this.prevOutRgba = null;
    this.width = 0;
    this.height = 0;
    this.sceneCuts = 0;
    this.stabilizedFrames = 0;
    this.flickerReductionSum = 0;
  }

  processUpscaledFrame(
    srcRgba: Uint8ClampedArray,
    srcW: number,
    srcH: number,
    outRgba: Uint8ClampedArray,
    outW: number,
    outH: number,
    strength = 0.36
  ): Uint8ClampedArray {
    if (
      !this.prevSrcRgba ||
      !this.prevOutRgba ||
      this.width !== outW ||
      this.height !== outH ||
      this.prevSrcRgba.length !== srcRgba.length
    ) {
      this.width = outW;
      this.height = outH;
      this.prevSrcRgba = new Uint8ClampedArray(srcRgba);
      this.prevOutRgba = new Uint8ClampedArray(outRgba);
      return outRgba;
    }

    // Scene cut detection on source frame luminance grid
    const totalSrcPixels = srcW * srcH;
    const stride = Math.max(1, Math.floor(totalSrcPixels / 12_000));
    let srcDiffSum = 0;
    let changedCount = 0;
    let sampled = 0;
    for (let i = 0; i < totalSrcPixels; i += stride) {
      const p = i * 4;
      const d =
        (Math.abs(srcRgba[p] - this.prevSrcRgba[p]) +
          Math.abs(srcRgba[p + 1] - this.prevSrcRgba[p + 1]) +
          Math.abs(srcRgba[p + 2] - this.prevSrcRgba[p + 2])) /
        3;
      srcDiffSum += d;
      if (d > 28) changedCount++;
      sampled++;
    }

    const meanSrcDiff = srcDiffSum / Math.max(1, sampled);
    const changedFrac = changedCount / Math.max(1, sampled);

    if (meanSrcDiff > 24 || changedFrac > 0.48) {
      // Hard cut: clear history cleanly so previous scene never ghosts onto new cut
      this.sceneCuts++;
      this.prevSrcRgba.set(srcRgba);
      this.prevOutRgba.set(outRgba);
      return outRgba;
    }

    if (strength <= 0.01) {
      this.prevSrcRgba.set(srcRgba);
      this.prevOutRgba.set(outRgba);
      return outRgba;
    }

    const scaleX = srcW / outW;
    const scaleY = srcH / outH;
    const prevSrc = this.prevSrcRgba;
    const prevOut = this.prevOutRgba;

    const sxOff = new Int32Array(outW);
    for (let x = 0; x < outW; x++) {
      sxOff[x] = Math.min(srcW - 1, Math.floor(x * scaleX)) * 4;
    }

    let rawOutDelta = 0;
    let stabOutDelta = 0;
    let statCount = 0;

    for (let y = 0; y < outH; y++) {
      const sy = Math.min(srcH - 1, Math.floor(y * scaleY));
      const srcRowOff = sy * srcW * 4;
      const outRowOff = y * outW * 4;
      const sampleRow = (y & 3) === 0;
      for (let x = 0; x < outW; x++) {
        const sp = srcRowOff + sxOff[x];
        const srcMotSum =
          Math.abs(srcRgba[sp] - prevSrc[sp]) +
          Math.abs(srcRgba[sp + 1] - prevSrc[sp + 1]) +
          Math.abs(srcRgba[sp + 2] - prevSrc[sp + 2]);

        const op = outRowOff + x * 4;
        const trackSample = sampleRow && (x & 3) === 0;

        if (srcMotSum >= 30 && !trackSample) {
          continue;
        }

        const pr = prevOut[op];
        const pg = prevOut[op + 1];
        const pb = prevOut[op + 2];
        const or = outRgba[op];
        const og = outRgba[op + 1];
        const ob = outRgba[op + 2];
        const outDiffSum = Math.abs(or - pr) + Math.abs(og - pg) + Math.abs(ob - pb);

        if (trackSample) {
          rawOutDelta += outDiffSum / 3;
        }

        // Motion-adaptive temporal blend: stabilize static texture & subtle flicker, leave motion crisp
        if (srcMotSum < 30 && outDiffSum < 90) {
          const motionGate = 1 - srcMotSum / 30;
          const colorGate = 1 - outDiffSum / 90;
          const alpha = strength * motionGate * colorGate;
          if (alpha > 0.01) {
            const a256 = Math.round(alpha * 256);
            const inv256 = 256 - a256;
            outRgba[op] = (or * inv256 + pr * a256 + 128) >> 8;
            outRgba[op + 1] = (og * inv256 + pg * a256 + 128) >> 8;
            outRgba[op + 2] = (ob * inv256 + pb * a256 + 128) >> 8;
          }
        }

        if (trackSample) {
          stabOutDelta +=
            (Math.abs(outRgba[op] - pr) +
              Math.abs(outRgba[op + 1] - pg) +
              Math.abs(outRgba[op + 2] - pb)) /
            3;
          statCount++;
        }
      }
    }

    if (statCount > 0 && rawOutDelta > 0) {
      this.flickerReductionSum += Math.max(0, (rawOutDelta - stabOutDelta) / rawOutDelta);
      this.stabilizedFrames++;
    }

    this.prevSrcRgba.set(srcRgba);
    this.prevOutRgba.set(outRgba);
    return outRgba;
  }

  getAverageFlickerSuppressionPercent(): number {
    if (this.stabilizedFrames === 0) return 0;
    return Number(((this.flickerReductionSum / this.stabilizedFrames) * 100).toFixed(1));
  }
}
