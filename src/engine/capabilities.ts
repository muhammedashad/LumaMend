import { canEncodeVideo, type VideoCodec } from 'mediabunny';

export type VideoEncoderChoice = 'h264' | 'h265' | 'av1' | 'vp9';

export interface VideoCodecCapability {
  id: VideoEncoderChoice;
  mediabunnyCodec: VideoCodec;
  label: string;
  container: 'mp4' | 'webm';
  supported: boolean;
  supportsQuantizer: boolean;
  note: string;
}

export interface HardwareCapabilityProfile {
  hasWebGPU: boolean;
  webGpuAdapterLabel?: string;
  webGpuMaxTextureDimension2D: number | null;
  webGpuMaxBufferSizeBytes: number | null;
  hasWebAssembly: boolean;
  hasWebWorkers: boolean;
  hasOffscreenCanvas: boolean;
  hasWebCodecs: boolean;
  hasHardwareVideoEncoder?: boolean;
  hardwareConcurrency: number;
  deviceMemoryGb: number | null;
  isLowMemoryDevice: boolean;
  maxSafeImagePixels: number;
  maxSafeVideoOutputPixels: number;
  videoCodecs: Record<VideoEncoderChoice, VideoCodecCapability>;
  imageFormatsSupported: {
    png: boolean;
    webp: boolean;
    jpeg: boolean;
    avif: boolean;
  };
}

export interface UpscaleFeasibilityReport {
  allowed: boolean;
  requestedScale: 1 | 2 | 4;
  recommendedScale: 1 | 2 | 4;
  targetWidth: number;
  targetHeight: number;
  estimatedPeakMemoryMb: number;
  reason?: string;
  warning?: string;
}

const DEFAULT_CODECS: Record<VideoEncoderChoice, VideoCodecCapability> = {
  h264: {
    id: 'h264',
    mediabunnyCodec: 'avc',
    label: 'H.264 (AVC)',
    container: 'mp4',
    supported: false,
    supportsQuantizer: false,
    note: 'Most compatible MP4 video codec',
  },
  h265: {
    id: 'h265',
    mediabunnyCodec: 'hevc',
    label: 'H.265 (HEVC)',
    container: 'mp4',
    supported: false,
    supportsQuantizer: false,
    note: 'Higher compression efficiency for MP4',
  },
  av1: {
    id: 'av1',
    mediabunnyCodec: 'av1',
    label: 'AV1',
    container: 'mp4',
    supported: false,
    supportsQuantizer: false,
    note: 'Next-generation royalty-free MP4 compression',
  },
  vp9: {
    id: 'vp9',
    mediabunnyCodec: 'vp9',
    label: 'VP9',
    container: 'webm',
    supported: false,
    supportsQuantizer: false,
    note: 'Open royalty-free WebM video codec',
  },
};

let cachedProfile: HardwareCapabilityProfile | null = null;

async function probeCodecSupport(
  codec: VideoCodec,
  hasWebCodecs: boolean
): Promise<{ supported: boolean; supportsQuantizer: boolean }> {
  if (!hasWebCodecs) return { supported: false, supportsQuantizer: false };
  try {
    const supported = await canEncodeVideo(codec, {
      width: 1280,
      height: 720,
      bitrate: 4_500_000,
      frameRate: 30,
    });
    if (!supported) return { supported: false, supportsQuantizer: false };

    let supportsQuantizer = false;
    if (codec === 'vp9' || codec === 'av1' || codec === 'hevc') {
      try {
        const rawStr =
          codec === 'vp9'
            ? 'vp09.00.31.08'
            : codec === 'av1'
              ? 'av01.0.04M.08'
              : 'hvc1.1.6.L93.B0';
        const res = await VideoEncoder.isConfigSupported({
          codec: rawStr,
          width: 1280,
          height: 720,
          bitrateMode: 'quantizer',
          framerate: 30,
        });
        supportsQuantizer = Boolean(res.supported);
      } catch {
        supportsQuantizer = false;
      }
    }
    return { supported, supportsQuantizer };
  } catch {
    return { supported: false, supportsQuantizer: false };
  }
}

export async function detectHardwareCapabilities(
  forceRefresh = false
): Promise<HardwareCapabilityProfile> {
  if (cachedProfile && !forceRefresh) {
    return cachedProfile;
  }

  const hasWebAssembly = typeof WebAssembly !== 'undefined';
  const hasWebWorkers = typeof Worker !== 'undefined';
  const hasOffscreenCanvas = typeof OffscreenCanvas !== 'undefined';
  const hasWebCodecs =
    typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';

  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          deviceMemory?: number;
          gpu?: {
            requestAdapter?: () => Promise<{
              info?: { vendor?: string; architecture?: string; description?: string };
              limits?: {
                maxTextureDimension2D?: number;
                maxBufferSize?: number;
              };
            } | null>;
          };
        })
      : undefined;

  const hardwareConcurrency = nav?.hardwareConcurrency || 4;
  const deviceMemoryGb =
    typeof nav?.deviceMemory === 'number' && Number.isFinite(nav.deviceMemory)
      ? nav.deviceMemory
      : null;

  let hasWebGPU = false;
  let webGpuAdapterLabel = '';
  let webGpuMaxTextureDimension2D: number | null = null;
  let webGpuMaxBufferSizeBytes: number | null = null;

  if (nav?.gpu?.requestAdapter) {
    try {
      const adapter = await Promise.race([
        nav.gpu.requestAdapter(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 2000)),
      ]);
      if (adapter) {
        hasWebGPU = true;
        webGpuAdapterLabel = [adapter.info?.vendor, adapter.info?.architecture]
          .filter(Boolean)
          .join(' ');
        webGpuMaxTextureDimension2D = adapter.limits?.maxTextureDimension2D ?? null;
        webGpuMaxBufferSizeBytes = adapter.limits?.maxBufferSize ?? null;
      }
    } catch {
      hasWebGPU = false;
    }
  }

  let hasHardwareVideoEncoder = false;
  if (hasWebCodecs) {
    try {
      const hwRes = await VideoEncoder.isConfigSupported({
        codec: 'avc1.640028',
        width: 1920,
        height: 1080,
        bitrate: 10_000_000,
        framerate: 30,
        hardwareAcceleration: 'prefer-hardware',
      });
      hasHardwareVideoEncoder =
        Boolean(hwRes.supported) && hwRes.config?.hardwareAcceleration !== 'prefer-software';
    } catch {
      hasHardwareVideoEncoder = false;
    }
  }

  const isLowMemoryDevice =
    (deviceMemoryGb !== null && deviceMemoryGb <= 4) || hardwareConcurrency <= 2;

  const maxSafeImagePixels = isLowMemoryDevice ? 48_000_000 : 100_000_000;
  const maxSafeVideoOutputPixels = isLowMemoryDevice
    ? 1920 * 1080
    : hasWebGPU
      ? 3840 * 2160
      : 2560 * 1440;

  const [avcRes, hevcRes, av1Res, vp9Res] = await Promise.all([
    probeCodecSupport('avc', hasWebCodecs),
    probeCodecSupport('hevc', hasWebCodecs),
    probeCodecSupport('av1', hasWebCodecs),
    probeCodecSupport('vp9', hasWebCodecs),
  ]);

  const videoCodecs: Record<VideoEncoderChoice, VideoCodecCapability> = {
    h264: {
      ...DEFAULT_CODECS.h264,
      supported: avcRes.supported,
      supportsQuantizer: avcRes.supportsQuantizer,
    },
    h265: {
      ...DEFAULT_CODECS.h265,
      supported: hevcRes.supported,
      supportsQuantizer: hevcRes.supportsQuantizer,
    },
    av1: {
      ...DEFAULT_CODECS.av1,
      supported: av1Res.supported,
      supportsQuantizer: av1Res.supportsQuantizer,
    },
    vp9: {
      ...DEFAULT_CODECS.vp9,
      supported: vp9Res.supported,
      supportsQuantizer: vp9Res.supportsQuantizer,
    },
  };

  cachedProfile = {
    hasWebGPU,
    webGpuAdapterLabel: webGpuAdapterLabel || undefined,
    webGpuMaxTextureDimension2D,
    webGpuMaxBufferSizeBytes,
    hasWebAssembly,
    hasWebWorkers,
    hasOffscreenCanvas,
    hasWebCodecs,
    hasHardwareVideoEncoder,
    hardwareConcurrency,
    deviceMemoryGb,
    isLowMemoryDevice,
    maxSafeImagePixels,
    maxSafeVideoOutputPixels,
    videoCodecs,
    imageFormatsSupported: {
      png: true,
      webp: true,
      jpeg: true,
      avif: hasWebAssembly,
    },
  };

  return cachedProfile;
}

export function alignEvenDimensions(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.max(2, Math.round(width) & ~1),
    height: Math.max(2, Math.round(height) & ~1),
  };
}

/**
 * Evaluates whether the user's browser and device memory can safely execute
 * the selected AI upscale factor without canvas allocation errors or OOM crashes.
 */
export function evaluateUpscaleFeasibility(
  mediaKind: 'image' | 'video',
  srcWidth: number,
  srcHeight: number,
  requestedScale: 1 | 2 | 4,
  caps: HardwareCapabilityProfile
): UpscaleFeasibilityReport {
  const rawW = srcWidth * requestedScale;
  const rawH = srcHeight * requestedScale;
  const target = mediaKind === 'video' ? alignEvenDimensions(rawW, rawH) : { width: rawW, height: rawH };
  const targetPixels = target.width * target.height;
  const estimatedPeakMemoryMb = Math.round((targetPixels * 4 * 5) / (1024 * 1024));

  if (mediaKind === 'image') {
    if (target.width > 16384 || target.height > 16384 || targetPixels > caps.maxSafeImagePixels) {
      const altScale: 1 | 2 =
        srcWidth * 2 <= 16384 &&
        srcHeight * 2 <= 16384 &&
        srcWidth * srcHeight * 4 <= caps.maxSafeImagePixels
          ? 2
          : 1;
      return {
        allowed: false,
        requestedScale,
        recommendedScale: altScale,
        targetWidth: target.width,
        targetHeight: target.height,
        estimatedPeakMemoryMb,
        reason: `${requestedScale}× on ${srcWidth}×${srcHeight} produces ${target.width}×${target.height} (~${estimatedPeakMemoryMb} MB buffer overhead), exceeding browser 2D canvas/memory limits (${caps.isLowMemoryDevice ? 'low-memory device' : '100 MP cap'}). Select ${altScale}× instead.`,
      };
    }

    if (targetPixels > 36_000_000 && caps.isLowMemoryDevice) {
      return {
        allowed: true,
        requestedScale,
        recommendedScale: requestedScale === 4 ? 2 : requestedScale,
        targetWidth: target.width,
        targetHeight: target.height,
        estimatedPeakMemoryMb,
        warning: `Large ${target.width}×${target.height} output on limited memory; smaller tiled patches will be used to stay within memory limits.`,
      };
    }

    return {
      allowed: true,
      requestedScale,
      recommendedScale: requestedScale,
      targetWidth: target.width,
      targetHeight: target.height,
      estimatedPeakMemoryMb,
    };
  }

  // Video constraints are stricter due to per-frame WebCodecs encoder surfaces & temporal buffers
  if (
    requestedScale === 4 &&
    (!caps.hasWebGPU || caps.isLowMemoryDevice || targetPixels > caps.maxSafeVideoOutputPixels)
  ) {
    const recommended: 1 | 2 =
      srcWidth * 2 * (srcHeight * 2) <= caps.maxSafeVideoOutputPixels ? 2 : 1;
    return {
      allowed: false,
      requestedScale,
      recommendedScale: recommended,
      targetWidth: target.width,
      targetHeight: target.height,
      estimatedPeakMemoryMb,
      reason: `4× video upscaling (${srcWidth}×${srcHeight} → ${target.width}×${target.height}) requires WebGPU acceleration, non-low-memory RAM, and ≤4K output (${Math.round(
        caps.maxSafeVideoOutputPixels / 1_000_000
      )} MP). Select ${recommended}× or use an explicit resolution preset (e.g. 1080p / 4K).`,
    };
  }

  if (targetPixels > caps.maxSafeVideoOutputPixels && requestedScale > 1) {
    return {
      allowed: false,
      requestedScale,
      recommendedScale: 1,
      targetWidth: target.width,
      targetHeight: target.height,
      estimatedPeakMemoryMb,
      reason: `Target video output ${target.width}×${target.height} exceeds this device's safe WebCodecs surface budget (${Math.round(
        caps.maxSafeVideoOutputPixels / 1_000_000
      )} MP). Use 1× enhancement or a lower resolution preset.`,
    };
  }

  const warning =
    !caps.hasWebGPU && requestedScale > 1
      ? 'WebGPU unavailable — running WASM CPU fallback, which is significantly slower on multi-second videos.'
      : requestedScale === 4
        ? `4× upscaling renders ${target.width}×${target.height} (~${estimatedPeakMemoryMb} MB frame buffers) and increases render time. Consider 2× if you prefer faster turnaround.`
        : undefined;

  return {
    allowed: true,
    requestedScale,
    recommendedScale: requestedScale,
    targetWidth: target.width,
    targetHeight: target.height,
    estimatedPeakMemoryMb,
    warning,
  };
}

export async function canEncodeResolution(
  codec: VideoCodec,
  width: number,
  height: number,
  bitrateBps: number,
  fps: number
): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined') return false;
  try {
    return await canEncodeVideo(codec, {
      width,
      height,
      bitrate: bitrateBps,
      frameRate: fps,
    });
  } catch {
    return false;
  }
}
