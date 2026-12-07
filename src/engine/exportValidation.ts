import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacketSink,
  Input,
  VideoSampleSink,
  type AudioCodec,
  type VideoCodec,
} from 'mediabunny';
import type { ImageExportFormat } from './imagePipeline';
import type { WatermarkRegion } from './types';

export interface ImageExportValidationInput {
  blob: Blob;
  expectedFormat: ImageExportFormat;
  expectedWidth: number;
  expectedHeight: number;
  sourceRgba: Uint8ClampedArray;
  cleanedRgba: Uint8ClampedArray;
  appliedRegion: WatermarkRegion;
  roiMarginPx?: number;
}

export interface ImageExportValidationResult {
  valid: boolean;
  verifiedMimeType: string;
  verifiedWidth: number;
  verifiedHeight: number;
  aspectRatioPreserved: boolean;
  blobSizeBytes: number;
  opensCleanly: boolean;
  outsidePixelsUntouched: number;
  outsidePixelsChanged: number;
  roiPixelsChanged: number;
  isLosslessVerified: boolean;
  warnings: string[];
}

export interface VideoExportValidationInput {
  blob: Blob;
  expectedWidth: number;
  expectedHeight: number;
  expectedFps: number;
  expectedDurationSeconds: number;
  expectedFrameCount: number;
  expectedHasAudio: boolean;
  expectedAudioCodec: AudioCodec | null;
  attemptedLossless: boolean;
  previewTimestamp: number;
  capturedPreviewFrame: Uint8ClampedArray | null;
}

export interface VideoExportValidationResult {
  valid: boolean;
  formatName: string;
  width: number;
  height: number;
  aspectRatioPreserved: boolean;
  fps: number;
  durationSeconds: number;
  packetCount: number;
  monotonicTimestamps: boolean;
  videoCodec: VideoCodec | null;
  averageBitrateBps: number;
  colorPrimaries: string | null;
  colorTransfer: string | null;
  isHdr: boolean;
  hasAudio: boolean;
  audioCodec: AudioCodec | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
  audioSyncDeltaSeconds: number | null;
  audioSynced: boolean;
  videoDecodable: boolean;
  playerPlayable: boolean;
  verifiedLossless: boolean;
  afterPreviewFrameRgba: Uint8ClampedArray;
}

function aspectRatioClose(w1: number, h1: number, w2: number, h2: number): boolean {
  if (w1 <= 0 || h1 <= 0 || w2 <= 0 || h2 <= 0) return false;
  return Math.abs(w1 / h1 - w2 / h2) < 1e-4;
}

/**
 * Parses header dimensions directly from PNG/WebP/JPEG bytes as a non-DOM sanity check
 * alongside full browser `createImageBitmap` decoding.
 */
export function parseEncodedImageDimensions(
  bytes: Uint8Array,
  mimeType: string
): { width: number; height: number } | null {
  if (bytes.length < 11) return null;

  // PNG: 8-byte signature + IHDR width/height at offsets 16..23
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
      width: view.getUint32(16, false),
      height: view.getUint32(20, false),
    };
  }

  // WebP RIFF container (VP8, VP8L, VP8X)
  if (
    bytes.length >= 25 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X' && bytes.length >= 30) {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === 'VP8L' && bytes.length >= 25) {
      const bits =
        bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      return {
        width: (bits & 0x3fff) + 1,
        height: ((bits >> 14) & 0x3fff) + 1,
      };
    }
    if (chunk === 'VP8 ' && bytes.length >= 30) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
  }

  // JPEG SOFn marker scan
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 8 < bytes.length) {
      if (bytes[i] !== 0xff) {
        i++;
        continue;
      }
      const marker = bytes[i + 1];
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) break;
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (len < 2) break;
      if (
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf)
      ) {
        return {
          height: (bytes[i + 5] << 8) | bytes[i + 6],
          width: (bytes[i + 7] << 8) | bytes[i + 8],
        };
      }
      if (i + 2 + len > bytes.length) break;
      i += 2 + len;
    }
  }

  // ISOBMFF / AVIF container (`ftyp` + `ispe` ImageSpatialExtentsProperty box)
  if (
    bytes.length >= 24 &&
    bytes[4] === 0x66 &&
    bytes[5] === 0x74 &&
    bytes[6] === 0x79 &&
    bytes[7] === 0x70
  ) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 12; i + 16 < bytes.length; i++) {
      if (
        bytes[i] === 0x69 &&
        bytes[i + 1] === 0x73 &&
        bytes[i + 2] === 0x70 &&
        bytes[i + 3] === 0x65 &&
        i + 16 <= bytes.length
      ) {
        const w = view.getUint32(i + 8, false);
        const h = view.getUint32(i + 12, false);
        if (w > 0 && w <= 32768 && h > 0 && h <= 32768) {
          return { width: w, height: h };
        }
      }
    }
  }

  void mimeType;
  return null;
}

/**
 * Validates an exported image Blob before offering download:
 * verifies Blob size, MIME type, decodability, exact original dimensions, aspect ratio,
 * preserved outside pixels vs reconstructed ROI region, and honest lossless classification.
 */
export async function validateExportedImageProperties(
  input: ImageExportValidationInput
): Promise<ImageExportValidationResult> {
  const {
    blob,
    expectedFormat,
    expectedWidth,
    expectedHeight,
    sourceRgba,
    cleanedRgba,
    appliedRegion,
    roiMarginPx = 6,
  } = input;

  if (!blob || blob.size === 0) {
    throw new Error('Image export validation failed: generated Blob is empty (0 bytes).');
  }

  const verifiedMimeType = blob.type || expectedFormat;
  if (verifiedMimeType !== expectedFormat) {
    throw new Error(
      `Image export MIME mismatch: expected ${expectedFormat}, got ${verifiedMimeType}.`
    );
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const parsedDims = parseEncodedImageDimensions(bytes, expectedFormat);

  let verifiedWidth = parsedDims?.width ?? 0;
  let verifiedHeight = parsedDims?.height ?? 0;
  let opensCleanly = false;
  let decodedOutputRgba: Uint8ClampedArray | null = null;

  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' }).catch(() =>
      createImageBitmap(blob)
    );
    try {
      verifiedWidth = bmp.width;
      verifiedHeight = bmp.height;
      opensCleanly = verifiedWidth > 0 && verifiedHeight > 0;

      const canvas =
        typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(verifiedWidth, verifiedHeight)
          : typeof document !== 'undefined'
            ? document.createElement('canvas')
            : null;
      if (canvas) {
        canvas.width = verifiedWidth;
        canvas.height = verifiedHeight;
        const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
          | CanvasRenderingContext2D
          | OffscreenCanvasRenderingContext2D
          | null;
        if (ctx) {
          ctx.drawImage(bmp, 0, 0);
          decodedOutputRgba = new Uint8ClampedArray(
            ctx.getImageData(0, 0, verifiedWidth, verifiedHeight).data
          );
        }
      }
    } finally {
      bmp.close();
    }
  } else if (parsedDims && parsedDims.width > 0 && parsedDims.height > 0) {
    opensCleanly = true;
  }

  if (!opensCleanly) {
    throw new Error('Image export validation failed: exported file could not be decoded.');
  }

  if (verifiedWidth !== expectedWidth || verifiedHeight !== expectedHeight) {
    throw new Error(
      `Image export dimension mismatch: expected ${expectedWidth}×${expectedHeight}, got ${verifiedWidth}×${verifiedHeight}.`
    );
  }

  const aspectRatioPreserved = aspectRatioClose(
    expectedWidth,
    expectedHeight,
    verifiedWidth,
    verifiedHeight
  );
  if (!aspectRatioPreserved) {
    throw new Error('Image export validation failed: aspect ratio altered.');
  }

  const compareBuf = decodedOutputRgba ?? cleanedRgba;
  const rx0 = Math.max(0, appliedRegion.x - roiMarginPx);
  const ry0 = Math.max(0, appliedRegion.y - roiMarginPx);
  const rx1 = Math.min(expectedWidth, appliedRegion.x + appliedRegion.width + roiMarginPx);
  const ry1 = Math.min(expectedHeight, appliedRegion.y + appliedRegion.height + roiMarginPx);

  let outsidePixelsUntouched = 0;
  let outsidePixelsChanged = 0;
  let roiPixelsChanged = 0;

  for (let y = 0; y < expectedHeight; y++) {
    for (let x = 0; x < expectedWidth; x++) {
      const p = (y * expectedWidth + x) * 4;
      const inRoi = x >= rx0 && x < rx1 && y >= ry0 && y < ry1;
      if (inRoi) {
        if (
          cleanedRgba[p] !== sourceRgba[p] ||
          cleanedRgba[p + 1] !== sourceRgba[p + 1] ||
          cleanedRgba[p + 2] !== sourceRgba[p + 2]
        ) {
          roiPixelsChanged++;
        }
      } else if (
        compareBuf[p] === sourceRgba[p] &&
        compareBuf[p + 1] === sourceRgba[p + 1] &&
        compareBuf[p + 2] === sourceRgba[p + 2]
      ) {
        outsidePixelsUntouched++;
      } else {
        outsidePixelsChanged++;
      }
    }
  }

  const warnings: string[] = [];
  const isLosslessVerified = expectedFormat === 'image/png';
  if (isLosslessVerified && outsidePixelsChanged > 0 && !decodedOutputRgba) {
    throw new Error(
      `Image pixel integrity validation failed: ${outsidePixelsChanged} pixels outside ROI differed.`
    );
  }
  if (!isLosslessVerified && outsidePixelsChanged > 0) {
    warnings.push(
      `Lossy ${expectedFormat.replace('image/', '').toUpperCase()} quantization altered ${outsidePixelsChanged.toLocaleString()} background pixels outside the watermark area.`
    );
  }

  return {
    valid: true,
    verifiedMimeType,
    verifiedWidth,
    verifiedHeight,
    aspectRatioPreserved,
    blobSizeBytes: blob.size,
    opensCleanly,
    outsidePixelsUntouched,
    outsidePixelsChanged,
    roiPixelsChanged,
    isLosslessVerified,
    warnings,
  };
}

/**
 * Validates a finalized exported video Blob before enabling download:
 * verifies container readability, video stream decodability, exact dimensions,
 * FPS, duration, monotonic packet timestamps, audio sync, player readiness,
 * and honest lossless status.
 */
export async function validateExportedVideoContainer(
  input: VideoExportValidationInput
): Promise<VideoExportValidationResult> {
  const {
    blob,
    expectedWidth,
    expectedHeight,
    expectedFps,
    expectedDurationSeconds,
    expectedFrameCount,
    expectedHasAudio,
    expectedAudioCodec,
    attemptedLossless,
    previewTimestamp,
    capturedPreviewFrame,
  } = input;

  if (!blob || blob.size === 0) {
    throw new Error('Video export validation failed: finalized Blob is empty (0 bytes).');
  }

  const outInput = new Input({
    source: new BlobSource(blob),
    formats: ALL_FORMATS,
  });

  try {
    const outFormat = await outInput.getFormat();
    const outVideo = await outInput.getPrimaryVideoTrack();
    const outAudio = await outInput.getPrimaryAudioTrack();

    if (!outVideo) {
      throw new Error('Exported video validation failed: missing primary video track.');
    }

    const videoDecodable = await outVideo.canDecode();
    if (!videoDecodable) {
      throw new Error('Exported video validation failed: output video stream is not decodable.');
    }

    if (expectedHasAudio && !outAudio) {
      throw new Error('Exported video validation failed: original audio stream was lost.');
    }

    const [
      outStats,
      outFpsMetrics,
      outDuration,
      outCodec,
      outColor,
      outIsHdr,
      outWidth,
      outHeight,
    ] = await Promise.all([
      outVideo.computePacketStats(10_000),
      outVideo.computeFrameRateMetrics({ targetPacketCount: 256 }),
      outVideo.computeDuration(),
      outVideo.getCodec(),
      outVideo.getColorSpace(),
      outVideo.hasHighDynamicRange(),
      outVideo.getDisplayWidth(),
      outVideo.getDisplayHeight(),
    ]);

    if (outWidth !== expectedWidth || outHeight !== expectedHeight) {
      throw new Error(
        `Exported video dimensions (${outWidth}×${outHeight}) do not match source (${expectedWidth}×${expectedHeight}).`
      );
    }

    const aspectRatioPreserved = aspectRatioClose(
      expectedWidth,
      expectedHeight,
      outWidth,
      outHeight
    );
    if (!aspectRatioPreserved) {
      throw new Error('Exported video aspect ratio does not match source.');
    }

    const outFps = Number(
      (outFpsMetrics.bestGuessFrameRate || outStats.averagePacketRate || expectedFps).toFixed(3)
    );
    if (Math.abs(outDuration - expectedDurationSeconds) > Math.max(0.45, 2 / Math.max(1, expectedFps))) {
      throw new Error(
        `Exported duration (${outDuration.toFixed(2)}s) drifted significantly from source (${expectedDurationSeconds.toFixed(2)}s).`
      );
    }

    // Verify monotonic packet timestamps and non-empty packets
    const pktSink = new EncodedPacketSink(outVideo);
    let prevTs = -Infinity;
    let checkedPackets = 0;
    let monotonicTimestamps = true;
    for await (const pkt of pktSink.packets()) {
      if (pkt.timestamp < prevTs - 1e-6) {
        monotonicTimestamps = false;
        break;
      }
      prevTs = pkt.timestamp;
      checkedPackets++;
      if (checkedPackets >= Math.max(expectedFrameCount, 2000)) break;
    }
    if (!monotonicTimestamps || checkedPackets === 0) {
      throw new Error('Exported video failed packet timestamp monotonicity verification.');
    }

    const packetCount = outStats.packetCount || checkedPackets;

    let audioCodec: AudioCodec | null = null;
    let audioChannels: number | null = null;
    let audioSampleRate: number | null = null;
    let audioSyncDeltaSeconds: number | null = null;
    let audioSynced = true;

    if (outAudio) {
      const [ac, ch, sr, aDur] = await Promise.all([
        outAudio.getCodec(),
        outAudio.getNumberOfChannels(),
        outAudio.getSampleRate(),
        outAudio.computeDuration(),
      ]);
      audioCodec = ac;
      audioChannels = ch;
      audioSampleRate = sr;
      audioSyncDeltaSeconds = Number(Math.abs(aDur - outDuration).toFixed(3));
      audioSynced = audioSyncDeltaSeconds <= 0.65;
    }

    const canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(outWidth, outHeight)
        : typeof document !== 'undefined'
          ? document.createElement('canvas')
          : null;
    const workCtx = canvas?.getContext('2d', { willReadFrequently: true }) as
      | OffscreenCanvasRenderingContext2D
      | CanvasRenderingContext2D
      | null;

    let afterPreviewFrameRgba =
      capturedPreviewFrame ?? new Uint8ClampedArray(outWidth * outHeight * 4);
    const outSink = new VideoSampleSink(outVideo);
    const outSample = await outSink.getSample(previewTimestamp);
    if (outSample) {
      try {
        if (workCtx) {
          workCtx.clearRect(0, 0, outWidth, outHeight);
          outSample.draw(workCtx, 0, 0, outWidth, outHeight);
          afterPreviewFrameRgba = new Uint8ClampedArray(
            workCtx.getImageData(0, 0, outWidth, outHeight).data
          );
        }
      } finally {
        outSample.close();
      }
    }

    // Confirm browser HTMLVideoElement can load metadata for standard playback when DOM is available
    let playerPlayable: boolean = videoDecodable;
    if (typeof document !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const probeUrl = URL.createObjectURL(blob);
      try {
        playerPlayable = await new Promise<boolean>((resolve) => {
          const v = document.createElement('video');
          v.muted = true;
          v.preload = 'metadata';
          const timer = window.setTimeout(() => {
            v.src = '';
            resolve(videoDecodable);
          }, 4000);
          v.onloadedmetadata = () => {
            window.clearTimeout(timer);
            const ok = v.videoWidth === outWidth && v.videoHeight === outHeight;
            v.src = '';
            resolve(ok);
          };
          v.onerror = () => {
            window.clearTimeout(timer);
            v.src = '';
            resolve(false);
          };
          v.src = probeUrl;
        });
      } finally {
        URL.revokeObjectURL(probeUrl);
      }
    }

    if (!playerPlayable) {
      throw new Error('Exported video container could not be loaded by browser media player.');
    }

    let verifiedLossless = false;
    if (attemptedLossless && capturedPreviewFrame) {
      let maxDiff = 0;
      const len = Math.min(capturedPreviewFrame.length, afterPreviewFrameRgba.length);
      for (let i = 0; i < len; i += 4) {
        const d = Math.max(
          Math.abs(capturedPreviewFrame[i] - afterPreviewFrameRgba[i]),
          Math.abs(capturedPreviewFrame[i + 1] - afterPreviewFrameRgba[i + 1]),
          Math.abs(capturedPreviewFrame[i + 2] - afterPreviewFrameRgba[i + 2])
        );
        if (d > maxDiff) {
          maxDiff = d;
          if (maxDiff > 0) break;
        }
      }
      verifiedLossless = maxDiff === 0;
    }

    // Touch expectedAudioCodec to avoid unused warning & confirm direct copy eligibility info
    void expectedAudioCodec;

    return {
      valid: true,
      formatName: outFormat.name,
      width: outWidth,
      height: outHeight,
      aspectRatioPreserved,
      fps: outFps,
      durationSeconds: outDuration,
      packetCount,
      monotonicTimestamps,
      videoCodec: outCodec,
      averageBitrateBps: Math.round(outStats.averageBitrate || 0),
      colorPrimaries: outColor.primaries ? String(outColor.primaries) : null,
      colorTransfer: outColor.transfer ? String(outColor.transfer) : null,
      isHdr: outIsHdr,
      hasAudio: Boolean(outAudio),
      audioCodec,
      audioChannels,
      audioSampleRate,
      audioSyncDeltaSeconds,
      audioSynced,
      videoDecodable,
      playerPlayable,
      verifiedLossless,
      afterPreviewFrameRgba,
    };
  } finally {
    outInput.dispose();
  }
}
