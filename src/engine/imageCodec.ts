import avifEncodeFallback from '@jsquash/avif/encode';
import avifEncWasmUrl from '@jsquash/avif/codec/enc/avif_enc.wasm?url';
import { init as initAvifFallback } from '@jsquash/avif/encode';
import { extractColorMetadata, injectPngColorMetadata } from './pngMetadata';
import { parseEncodedImageDimensions } from './exportValidation';
import { formatBytes } from '@/lib/utils';

export type EnhancedImageFormat =
  | 'original'
  | 'image/png'
  | 'image/webp'
  | 'image/jpeg'
  | 'image/avif';

export type ConcreteImageMime = 'image/png' | 'image/webp' | 'image/jpeg' | 'image/avif';

export type ExportQualityTier = 'maximum' | 'high' | 'balanced' | 'small-file';

export interface QualityTierSpec {
  id: ExportQualityTier;
  label: string;
  imageQuality: number;
  videoBppMultiplier: number;
  videoQuantizer: number;
  description: string;
}

export const EXPORT_QUALITY_TIERS: Record<ExportQualityTier, QualityTierSpec> = {
  maximum: {
    id: 'maximum',
    label: 'Maximum',
    imageQuality: 96,
    videoBppMultiplier: 1.35,
    videoQuantizer: 16,
    description: 'Archival fidelity; highest bitrate / quality ceiling',
  },
  high: {
    id: 'high',
    label: 'High',
    imageQuality: 88,
    videoBppMultiplier: 1.0,
    videoQuantizer: 24,
    description: 'Crisp visual quality with smart perceptual efficiency',
  },
  balanced: {
    id: 'balanced',
    label: 'Balanced',
    imageQuality: 78,
    videoBppMultiplier: 0.68,
    videoQuantizer: 32,
    description: 'Substantial size reduction while preserving clean detail',
  },
  'small-file': {
    id: 'small-file',
    label: 'Small File',
    imageQuality: 62,
    videoBppMultiplier: 0.42,
    videoQuantizer: 40,
    description: 'Compact web-friendly size without harsh blockiness',
  },
};

export interface DecodedEnhancedImage {
  file: File;
  filename: string;
  originalMime: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  hasAlpha: boolean;
  originalUrl: string;
  rawMetadata: ReturnType<typeof extractColorMetadata>;
}

const ACCEPTED_MEDIA_IMAGE_MIME = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/avif',
]);
const ACCEPTED_MEDIA_IMAGE_EXT = /\.(png|jpe?g|webp|avif)$/i;

export function validateAnyInputImage(file: File): { valid: boolean; reason?: string } {
  const mime = file.type.toLowerCase();
  if (!ACCEPTED_MEDIA_IMAGE_MIME.has(mime) && !ACCEPTED_MEDIA_IMAGE_EXT.test(file.name)) {
    return {
      valid: false,
      reason: `Unsupported image format "${file.name}". Supported: PNG, JPG, JPEG, WebP, AVIF.`,
    };
  }
  if (file.size <= 0) {
    return { valid: false, reason: 'File is empty (0 bytes).' };
  }
  return { valid: true };
}

export function resolveConcreteImageMime(
  requested: EnhancedImageFormat,
  sourceFile: File
): ConcreteImageMime {
  if (requested !== 'original') return requested;
  const mime = sourceFile.type.toLowerCase();
  if (mime === 'image/webp' || /\.webp$/i.test(sourceFile.name)) return 'image/webp';
  if (mime === 'image/avif' || /\.avif$/i.test(sourceFile.name)) return 'image/avif';
  if (mime === 'image/jpeg' || mime === 'image/jpg' || /\.jpe?g$/i.test(sourceFile.name)) {
    return 'image/jpeg';
  }
  return 'image/png';
}

export function extensionForMime(mime: ConcreteImageMime): string {
  switch (mime) {
    case 'image/webp':
      return 'webp';
    case 'image/avif':
      return 'avif';
    case 'image/jpeg':
      return 'jpg';
    default:
      return 'png';
  }
}

export function formatLabelForMime(mime: ConcreteImageMime): string {
  switch (mime) {
    case 'image/webp':
      return 'WebP';
    case 'image/avif':
      return 'AVIF';
    case 'image/jpeg':
      return 'JPEG';
    default:
      return 'PNG';
  }
}

export function hasAlphaTransparency(rgba: Uint8ClampedArray): boolean {
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] < 255) return true;
  }
  return false;
}

export function compositeRgbaOnMatte(
  rgba: Uint8ClampedArray,
  matte: [number, number, number] = [255, 255, 255]
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3] / 255;
    const inv = 1 - a;
    out[i] = Math.round(rgba[i] * a + matte[0] * inv);
    out[i + 1] = Math.round(rgba[i + 1] * a + matte[1] * inv);
    out[i + 2] = Math.round(rgba[i + 2] * a + matte[2] * inv);
    out[i + 3] = 255;
  }
  return out;
}

/**
 * Separable premultiplied Lanczos-3 resampling for crisp scaling and artifact-free alpha edges.
 */
export function lanczosResampleRgba(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) {
    return new Uint8ClampedArray(src);
  }

  const sinc = (x: number) => {
    if (x === 0) return 1;
    const px = Math.PI * x;
    return Math.sin(px) / px;
  };
  const lanczos = (x: number, a = 3) => {
    const ax = Math.abs(x);
    if (ax >= a) return 0;
    return sinc(ax) * sinc(ax / a);
  };

  // Horizontal pass into Float32 premultiplied RGBA
  const tmp = new Float32Array(dstW * srcH * 4);
  const scaleX = srcW / dstW;
  const supportX = scaleX > 1 ? 3 * scaleX : 3;
  const invScaleX = scaleX > 1 ? 1 / scaleX : 1;

  for (let dx = 0; dx < dstW; dx++) {
    const center = (dx + 0.5) * scaleX - 0.5;
    const x0 = Math.max(0, Math.floor(center - supportX));
    const x1 = Math.min(srcW - 1, Math.ceil(center + supportX));
    const weights: number[] = [];
    let wSum = 0;
    for (let sx = x0; sx <= x1; sx++) {
      const w = lanczos((sx - center) * invScaleX);
      weights.push(w);
      wSum += w;
    }
    const norm = wSum !== 0 ? 1 / wSum : 1;

    for (let sy = 0; sy < srcH; sy++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      const rowBase = sy * srcW * 4;
      for (let k = 0; k < weights.length; k++) {
        const w = weights[k] * norm;
        const idx = rowBase + (x0 + k) * 4;
        const alpha = src[idx + 3] / 255;
        r += src[idx] * alpha * w;
        g += src[idx + 1] * alpha * w;
        b += src[idx + 2] * alpha * w;
        a += src[idx + 3] * w;
      }
      const dIdx = (sy * dstW + dx) * 4;
      tmp[dIdx] = r;
      tmp[dIdx + 1] = g;
      tmp[dIdx + 2] = b;
      tmp[dIdx + 3] = a;
    }
  }

  // Vertical pass
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const scaleY = srcH / dstH;
  const supportY = scaleY > 1 ? 3 * scaleY : 3;
  const invScaleY = scaleY > 1 ? 1 / scaleY : 1;

  for (let dy = 0; dy < dstH; dy++) {
    const center = (dy + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.floor(center - supportY));
    const y1 = Math.min(srcH - 1, Math.ceil(center + supportY));
    const weights: number[] = [];
    let wSum = 0;
    for (let sy = y0; sy <= y1; sy++) {
      const w = lanczos((sy - center) * invScaleY);
      weights.push(w);
      wSum += w;
    }
    const norm = wSum !== 0 ? 1 / wSum : 1;

    for (let dx = 0; dx < dstW; dx++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let k = 0; k < weights.length; k++) {
        const w = weights[k] * norm;
        const idx = ((y0 + k) * dstW + dx) * 4;
        r += tmp[idx] * w;
        g += tmp[idx + 1] * w;
        b += tmp[idx + 2] * w;
        a += tmp[idx + 3] * w;
      }
      const outIdx = (dy * dstW + dx) * 4;
      const aClamped = Math.max(0, Math.min(255, Math.round(a)));
      if (aClamped === 0) {
        out[outIdx] = 0;
        out[outIdx + 1] = 0;
        out[outIdx + 2] = 0;
        out[outIdx + 3] = 0;
      } else {
        const invAlpha = 255 / aClamped;
        out[outIdx] = Math.max(0, Math.min(255, Math.round(r * invAlpha)));
        out[outIdx + 1] = Math.max(0, Math.min(255, Math.round(g * invAlpha)));
        out[outIdx + 2] = Math.max(0, Math.min(255, Math.round(b * invAlpha)));
        out[outIdx + 3] = aClamped;
      }
    }
  }

  return out;
}

export async function decodeAnyImageFile(file: File): Promise<DecodedEnhancedImage> {
  const check = validateAnyInputImage(file);
  if (!check.valid) throw new Error(check.reason);

  const bytes = new Uint8Array(await file.arrayBuffer());
  const rawMetadata = extractColorMetadata(bytes, file.type.toLowerCase());

  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file, { colorSpaceConversion: 'none' });
  } catch {
    bmp = await createImageBitmap(file);
  }

  const width = bmp.width;
  const height = bmp.height;

  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) {
    bmp.close();
    throw new Error('Browser 2D Canvas context unavailable.');
  }

  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();

  const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
  return {
    file,
    filename: file.name,
    originalMime: file.type.toLowerCase() || `image/${extensionForMime(resolveConcreteImageMime('original', file))}`,
    width,
    height,
    rgba,
    hasAlpha: hasAlphaTransparency(rgba),
    originalUrl: URL.createObjectURL(file),
    rawMetadata,
  };
}

let avifWorkerInstance: Worker | null = null;
let avifJobSeq = 1;
const pendingAvifJobs = new Map<
  number,
  { resolve: (buf: ArrayBuffer) => void; reject: (err: Error) => void }
>();
let mainAvifInitPromise: Promise<unknown> | null = null;

async function encodeAvifAsync(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  quality100: number,
  speed = 6,
  lossless = false
): Promise<ArrayBuffer> {
  if (typeof Worker !== 'undefined') {
    if (!avifWorkerInstance) {
      avifWorkerInstance = new Worker(
        new URL('../workers/avifEncode.worker.ts', import.meta.url),
        { type: 'module' }
      );
      avifWorkerInstance.onmessage = (
        ev: MessageEvent<{ jobId: number; avifBuffer?: ArrayBuffer; error?: string }>
      ) => {
        const job = pendingAvifJobs.get(ev.data.jobId);
        if (!job) return;
        pendingAvifJobs.delete(ev.data.jobId);
        if (ev.data.error || !ev.data.avifBuffer) {
          job.reject(new Error(ev.data.error || 'AVIF encoding failed'));
        } else {
          job.resolve(ev.data.avifBuffer);
        }
      };
      avifWorkerInstance.onerror = (err) => {
        for (const [, p] of pendingAvifJobs) {
          p.reject(new Error(err.message || 'AVIF worker crashed'));
        }
        pendingAvifJobs.clear();
        avifWorkerInstance = null;
      };
    }

    const jobId = avifJobSeq++;
    const copy = new Uint8ClampedArray(rgba);
    return new Promise((resolve, reject) => {
      pendingAvifJobs.set(jobId, { resolve, reject });
      avifWorkerInstance!.postMessage(
        {
          jobId,
          width,
          height,
          rgbaBuffer: copy.buffer,
          quality: Math.max(1, Math.min(100, Math.round(quality100))),
          qualityAlpha: Math.max(60, Math.min(100, Math.round(quality100))),
          speed,
          subsample: lossless ? 3 : 1,
          lossless,
        },
        [copy.buffer]
      );
    });
  }

  if (!mainAvifInitPromise) {
    mainAvifInitPromise = initAvifFallback({
      locateFile: (file: string) => (file.endsWith('.wasm') ? avifEncWasmUrl : file),
    });
  }
  await mainAvifInitPromise;
  const imgData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  return avifEncodeFallback(imgData, {
    quality: Math.max(1, Math.min(100, Math.round(quality100))),
    qualityAlpha: Math.max(60, Math.min(100, Math.round(quality100))),
    speed,
    subsample: lossless ? 3 : 1,
    lossless,
    bitDepth: 8,
  });
}

export interface EncodeEnhancedImageInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  format: ConcreteImageMime;
  quality100: number;
  rawMetadata?: ReturnType<typeof extractColorMetadata>;
  matteRgb?: [number, number, number];
  /** Only true when PNG lossless or explicit lossless mode */
  preferLossless?: boolean;
}

export interface EncodedEnhancedImageOutput {
  blob: Blob;
  mimeType: ConcreteImageMime;
  width: number;
  height: number;
  isLossless: boolean;
  transparencyPreserved: boolean;
}

export async function encodeEnhancedImage(
  input: EncodeEnhancedImageInput
): Promise<EncodedEnhancedImageOutput> {
  const {
    rgba,
    width,
    height,
    format,
    quality100,
    rawMetadata,
    matteRgb = [255, 255, 255],
    preferLossless = false,
  } = input;

  const sourceHasAlpha = hasAlphaTransparency(rgba);

  if (format === 'image/avif') {
    const losslessAvif = preferLossless && quality100 >= 100;
    const avifBuf = await encodeAvifAsync(
      rgba,
      width,
      height,
      quality100,
      6,
      losslessAvif
    );
    const blob = new Blob([avifBuf], { type: 'image/avif' });
    if (blob.size === 0) throw new Error('AVIF encoder produced an empty file.');
    return {
      blob,
      mimeType: 'image/avif',
      width,
      height,
      isLossless: losslessAvif,
      transparencyPreserved: true,
    };
  }

  const encodeRgba =
    format === 'image/jpeg' && sourceHasAlpha
      ? compositeRgbaOnMatte(rgba, matteRgb)
      : rgba;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create 2D Canvas export context.');
  ctx.putImageData(new ImageData(new Uint8ClampedArray(encodeRgba), width, height), 0, 0);

  const q01 = Math.max(0.05, Math.min(1, quality100 / 100));
  const rawBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b && b.size > 0 ? resolve(b) : reject(new Error(`Browser failed to encode ${format}.`))),
      format,
      format === 'image/png' ? undefined : q01
    );
  });

  if (rawBlob.type && rawBlob.type !== format) {
    throw new Error(
      `Browser returned unexpected MIME type "${rawBlob.type}" instead of requested "${format}".`
    );
  }

  if (format === 'image/png') {
    let finalBlob = rawBlob;
    if (rawMetadata) {
      const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
      const withIcc = await injectPngColorMetadata(rawBytes, rawMetadata);
      const copy = new Uint8Array(withIcc.byteLength);
      copy.set(withIcc);
      finalBlob = new Blob([copy], { type: 'image/png' });
    }
    return {
      blob: finalBlob,
      mimeType: 'image/png',
      width,
      height,
      isLossless: true,
      transparencyPreserved: true,
    };
  }

  return {
    blob: rawBlob,
    mimeType: format,
    width,
    height,
    // Chrome/WebP canvas encoding at q<1.0 is lossy; even q=1.0 via 2D Canvas may apply lossy VP8/VP8L heuristically,
    // so never falsely label canvas WebP/JPEG as guaranteed lossless.
    isLossless: false,
    transparencyPreserved: format === 'image/webp',
  };
}

/**
 * Decodes an encoded Blob and verifies header + decoded dimensions as well as
 * objective PSNR (dB) fidelity against the reference uncompressed RGBA buffer.
 */
export async function verifyAndMeasureImageBlob(
  blob: Blob,
  expectedMime: ConcreteImageMime,
  expectedWidth: number,
  expectedHeight: number,
  refRgba: Uint8ClampedArray
): Promise<{
  verifiedWidth: number;
  verifiedHeight: number;
  psnrDb: number;
  aspectRatioPreserved: boolean;
}> {
  if (!blob || blob.size === 0) {
    throw new Error('Encoded image Blob is empty.');
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const headerDims = parseEncodedImageDimensions(bytes, expectedMime);

  let verifiedWidth = headerDims?.width ?? 0;
  let verifiedHeight = headerDims?.height ?? 0;
  let psnrDb = 40;

  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' }).catch(() =>
      createImageBitmap(blob)
    );
    try {
      verifiedWidth = bmp.width;
      verifiedHeight = bmp.height;

      const canvas =
        typeof OffscreenCanvas !== 'undefined'
          ? new OffscreenCanvas(verifiedWidth, verifiedHeight)
          : document.createElement('canvas');
      canvas.width = verifiedWidth;
      canvas.height = verifiedHeight;
      const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
        | OffscreenCanvasRenderingContext2D
        | CanvasRenderingContext2D
        | null;
      if (ctx && verifiedWidth === expectedWidth && verifiedHeight === expectedHeight) {
        ctx.drawImage(bmp, 0, 0);
        const outData = ctx.getImageData(0, 0, verifiedWidth, verifiedHeight).data;
        const step = Math.max(1, Math.floor((verifiedWidth * verifiedHeight) / 160_000));
        let sse = 0;
        let samples = 0;
        for (let i = 0; i < verifiedWidth * verifiedHeight; i += step) {
          const p = i * 4;
          const dr = outData[p] - refRgba[p];
          const dg = outData[p + 1] - refRgba[p + 1];
          const db = outData[p + 2] - refRgba[p + 2];
          sse += dr * dr + dg * dg + db * db;
          samples += 3;
        }
        const mse = sse / Math.max(1, samples);
        psnrDb = mse <= 1e-6 ? 99 : Number((10 * Math.log10((255 * 255) / mse)).toFixed(2));
      }
    } finally {
      bmp.close();
    }
  }

  if (verifiedWidth !== expectedWidth || verifiedHeight !== expectedHeight) {
    throw new Error(
      `Exported image dimensions (${verifiedWidth}×${verifiedHeight}) did not match expected (${expectedWidth}×${expectedHeight}).`
    );
  }

  const aspectRatioPreserved =
    Math.abs(verifiedWidth / verifiedHeight - expectedWidth / expectedHeight) < 1e-4;

  return { verifiedWidth, verifiedHeight, psnrDb, aspectRatioPreserved };
}

export function rgbaToObjectUrl(rgba: Uint8ClampedArray, width: number, height: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('Canvas context unavailable for preview'));
      return;
    }
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
    canvas.toBlob((b) => {
      if (!b) {
        reject(new Error('Preview PNG generation failed'));
        return;
      }
      resolve(URL.createObjectURL(b));
    }, 'image/png');
  });
}

export function estimateCompressedImageBytes(
  width: number,
  height: number,
  format: ConcreteImageMime,
  quality100: number,
  hasAlpha: boolean
): string {
  const pixels = width * height;
  const qNorm = Math.max(0.1, Math.min(1, quality100 / 100));
  let bpp: number;
  if (format === 'image/png') {
    bpp = hasAlpha ? 1.6 : 1.3;
  } else if (format === 'image/avif') {
    bpp = 0.08 + qNorm * qNorm * 0.45;
  } else if (format === 'image/webp') {
    bpp = 0.14 + qNorm * qNorm * 0.72 + (hasAlpha ? 0.12 : 0);
  } else {
    bpp = 0.18 + qNorm * qNorm * 0.95;
  }
  const est = Math.round(pixels * bpp);
  return `~${formatBytes(est)}`;
}
