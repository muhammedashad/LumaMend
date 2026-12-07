import UTIF from 'utif';
import UPNG from 'upng-js';
import * as exifr from 'exifr';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { extractColorMetadata, injectPngColorMetadata } from './pngMetadata';
import {
  compositeRgbaOnMatte,
  encodeEnhancedImage,
  hasAlphaTransparency,
  lanczosResampleRgba,
  rgbaToObjectUrl,
  verifyAndMeasureImageBlob,
  type ConcreteImageMime,
} from './imageCodec';
import { sniffImageMagic } from './formatMatrix';

export type ExtendedImageInputFormat =
  | 'png'
  | 'jpeg'
  | 'webp'
  | 'avif'
  | 'gif'
  | 'bmp'
  | 'ico'
  | 'tiff'
  | 'svg'
  | 'heic';

export type ImageStudioExportFormat =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/avif'
  | 'image/gif'
  | 'image/apng';

export interface AnimatedImageFrame {
  rgba: Uint8ClampedArray;
  delayMs: number;
}

export interface ImageExifField {
  key: string;
  label: string;
  value: string;
}

export interface DecodedStudioImage {
  file: File;
  filename: string;
  detectedFormat: ExtendedImageInputFormat;
  formatLabel: string;
  mimeType: string;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  hasAlpha: boolean;
  frames?: AnimatedImageFrame[];
  isAnimated: boolean;
  originalUrl: string;
  rawColorMetadata: ReturnType<typeof extractColorMetadata>;
  exifFields: ImageExifField[];
}

export interface ImageCropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ImageAdjustments {
  brightness: number; // -100 .. 100
  contrast: number; // -100 .. 100
  saturation: number; // -100 .. 100
  gamma: number; // 0.5 .. 2.0
  denoiseAmount: number; // 0 .. 100
  sharpenAmount: number; // 0 .. 100
}

export const DEFAULT_IMAGE_ADJUSTMENTS: ImageAdjustments = {
  brightness: 0,
  contrast: 0,
  saturation: 0,
  gamma: 1,
  denoiseAmount: 0,
  sharpenAmount: 0,
};

export interface ImageTransformOptions {
  targetFormat: ImageStudioExportFormat;
  quality: number; // 10..100
  losslessPngOptimization?: boolean; // when true on PNG, applies subtle perceptual quantization if paletteColors < 256
  pngPaletteColors?: number; // 0 = full lossless RGBA, 16..256 = quantized PNG
  preserveMetadata: boolean;
  crop?: ImageCropRect | null;
  rotateDeg?: number; // arbitrary degrees clockwise
  flipH?: boolean;
  flipV?: boolean;
  targetWidth?: number | null;
  targetHeight?: number | null;
  adjustments?: Partial<ImageAdjustments>;
  gifMaxColors?: number; // 16..256
  gifDelayMs?: number;
  filenameSuffix?: string;
}

export interface ProcessedStudioImageResult {
  originalFilename: string;
  outputFilename: string;
  blob: Blob;
  previewUrl: string;
  originalUrl: string;
  originalFormatLabel: string;
  outputFormat: ImageStudioExportFormat;
  outputFormatLabel: string;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  originalSizeBytes: number;
  outputSizeBytes: number;
  sizeDeltaPercent: number;
  hasAlpha: boolean;
  transparencyPreserved: boolean;
  metadataStripped: boolean;
  isAnimatedOutput: boolean;
  frameCount: number;
  processingTimeMs: number;
  warnings: string[];
}

export interface SampledPixelColor {
  x: number;
  y: number;
  r: number;
  g: number;
  b: number;
  a: number;
  hex: string;
  rgbLabel: string;
  hslLabel: string;
}

const ACCEPTED_EXTENDED_IMAGE_EXT =
  /\.(png|jpe?g|webp|avif|gif|bmp|ico|tiff?|svg|heic|heif)$/i;

export function validateExtendedImageFile(file: File): { valid: boolean; reason?: string } {
  if (!file || file.size <= 0) {
    return { valid: false, reason: 'File is empty (0 bytes).' };
  }
  if (!file.type.startsWith('image/') && !ACCEPTED_EXTENDED_IMAGE_EXT.test(file.name)) {
    return {
      valid: false,
      reason: `Unsupported image "${file.name}". Supported: PNG, JPG, JPEG, WebP, AVIF, GIF, BMP, TIFF, ICO, SVG, and HEIC (where browser-supported).`,
    };
  }
  return { valid: true };
}

export function sanitizeSvgMarkup(rawSvg: string): string {
  if (typeof DOMParser === 'undefined') {
    return rawSvg.replace(/<script[\s\S]*?<\/script>/gi, '');
  }
  const parser = new DOMParser();
  const doc = parser.parseFromString(rawSvg, 'image/svg+xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error('SVG XML parsing failed — file does not contain valid SVG markup.');
  }
  const svgEl = doc.documentElement;
  if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') {
    throw new Error('File is not a valid <svg> root document.');
  }

  const forbiddenTags = svgEl.querySelectorAll(
    'script, foreignObject, iframe, object, embed, link[rel="import"]'
  );
  for (const el of forbiddenTags) {
    el.remove();
  }

  const allNodes = [svgEl, ...Array.from(svgEl.querySelectorAll('*'))];
  for (const el of allNodes) {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on')) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (
        (name === 'href' || name === 'xlink:href' || name === 'src') &&
        !/^#[a-zA-Z0-9_-]+$/.test(val) &&
        !/^data:image\/(png|jpeg|webp|gif);base64,/i.test(val)
      ) {
        el.removeAttribute(attr.name);
      }
    }
  }

  const vb = svgEl.getAttribute('viewBox');
  const wAttr = Number.parseFloat(svgEl.getAttribute('width') ?? '');
  const hAttr = Number.parseFloat(svgEl.getAttribute('height') ?? '');
  if ((!Number.isFinite(wAttr) || wAttr <= 0 || !Number.isFinite(hAttr) || hAttr <= 0) && vb) {
    const parts = vb.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      svgEl.setAttribute('width', String(Math.round(parts[2])));
      svgEl.setAttribute('height', String(Math.round(parts[3])));
    }
  }
  return new XMLSerializer().serializeToString(svgEl);
}

/**
 * Pure TypeScript parser for uncompressed 24/32-bit BI_RGB BMP fallback
 * in case a strict headless browser environment fails `createImageBitmap(bmp)`.
 */
function tryDecodeBmpFallback(bytes: Uint8Array): { width: number; height: number; rgba: Uint8ClampedArray } | null {
  if (bytes.length < 54 || bytes[0] !== 0x42 || bytes[1] !== 0x4d) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pixelOffset = view.getUint32(10, true);
  const dibSize = view.getUint32(14, true);
  if (dibSize < 40) return null;
  const width = view.getInt32(18, true);
  const rawHeight = view.getInt32(22, true);
  const bpp = view.getUint16(28, true);
  const compression = view.getUint32(30, true);
  if (width <= 0 || rawHeight === 0 || compression !== 0 || (bpp !== 24 && bpp !== 32)) {
    return null;
  }
  const height = Math.abs(rawHeight);
  const topDown = rawHeight < 0;
  const bytesPerPx = bpp / 8;
  const rowStride = Math.floor((width * bpp + 31) / 32) * 4;
  if (pixelOffset + rowStride * height > bytes.length) return null;

  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcRow = topDown ? y : height - 1 - y;
    const srcRowStart = pixelOffset + srcRow * rowStride;
    for (let x = 0; x < width; x++) {
      const sp = srcRowStart + x * bytesPerPx;
      const dp = (y * width + x) * 4;
      rgba[dp] = bytes[sp + 2];
      rgba[dp + 1] = bytes[sp + 1];
      rgba[dp + 2] = bytes[sp];
      rgba[dp + 3] = bpp === 32 ? bytes[sp + 3] : 255;
    }
  }
  return { width, height, rgba };
}

function tryExtractBestIcoEntry(bytes: Uint8Array): Blob | null {
  if (bytes.length < 6 || bytes[0] !== 0 || bytes[1] !== 0 || bytes[2] !== 1 || bytes[3] !== 0) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(4, true);
  if (count <= 0 || bytes.length < 6 + count * 16) return null;

  let bestScore = -1;
  let bestSlice: Uint8Array | null = null;
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    const w = bytes[off] === 0 ? 256 : bytes[off];
    const h = bytes[off + 1] === 0 ? 256 : bytes[off + 1];
    const size = view.getUint32(off + 8, true);
    const imgOffset = view.getUint32(off + 12, true);
    if (imgOffset + size <= bytes.length && size > 8) {
      const slice = bytes.subarray(imgOffset, imgOffset + size);
      const isPng =
        slice[0] === 0x89 && slice[1] === 0x50 && slice[2] === 0x4e && slice[3] === 0x47;
      const score = w * h + (isPng ? 10_000 : 0);
      if (score > bestScore) {
        bestScore = score;
        bestSlice = slice;
      }
    }
  }
  if (!bestSlice) return null;
  const isPng =
    bestSlice[0] === 0x89 && bestSlice[1] === 0x50 && bestSlice[2] === 0x4e && bestSlice[3] === 0x47;
  if (!isPng) return null;
  const copy = new Uint8Array(bestSlice.byteLength);
  copy.set(bestSlice);
  return new Blob([copy], { type: 'image/png' });
}

async function decodeFramesWithImageDecoder(
  blob: Blob,
  mime: string
): Promise<AnimatedImageFrame[] | null> {
  const DecoderCtor = (globalThis as unknown as {
    ImageDecoder?: new (init: { data: ReadableStream | ArrayBuffer; type: string }) => {
      tracks: { ready: Promise<void>; selectedTrack: { frameCount: number } | null };
      decode: (opts: { frameIndex: number }) => Promise<{
        image: {
          displayWidth: number;
          displayHeight: number;
          duration?: number;
          close: () => void;
        };
      }>;
      close: () => void;
    };
  }).ImageDecoder;

  if (!DecoderCtor) return null;
  try {
    const buf = await blob.arrayBuffer();
    const dec = new DecoderCtor({ data: buf, type: mime });
    await dec.tracks.ready;
    const count = dec.tracks.selectedTrack?.frameCount ?? 1;
    if (count <= 1) {
      dec.close();
      return null;
    }
    const maxFrames = Math.min(count, 180);
    const frames: AnimatedImageFrame[] = [];
    let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
    let ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;

    for (let i = 0; i < maxFrames; i++) {
      const { image } = await dec.decode({ frameIndex: i });
      const w = image.displayWidth;
      const h = image.displayHeight;
      if (!canvas) {
        canvas =
          typeof OffscreenCanvas !== 'undefined'
            ? new OffscreenCanvas(w, h)
            : document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        ctx = canvas.getContext('2d', { willReadFrequently: true }) as
          | OffscreenCanvasRenderingContext2D
          | CanvasRenderingContext2D
          | null;
      }
      if (ctx) {
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(image as unknown as CanvasImageSource, 0, 0, w, h);
        const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);
        const delayMs = image.duration && image.duration > 0 ? Math.round(image.duration / 1000) : 80;
        frames.push({ rgba, delayMs: Math.max(20, delayMs) });
      }
      image.close();
    }
    dec.close();
    return frames.length > 1 ? frames : null;
  } catch {
    return null;
  }
}

async function extractExifSummary(file: File): Promise<ImageExifField[]> {
  try {
    const parsed = (await exifr.parse(file, {
      tiff: true,
      exif: true,
      gps: true,
      ifd0: {},
    })) as Record<string, unknown> | undefined;
    if (!parsed || typeof parsed !== 'object') return [];
    const wanted: Array<[string, string]> = [
      ['Make', 'Camera Make'],
      ['Model', 'Camera Model'],
      ['LensModel', 'Lens'],
      ['Software', 'Software'],
      ['DateTimeOriginal', 'Captured At'],
      ['ExposureTime', 'Exposure Time'],
      ['FNumber', 'Aperture (f/)'],
      ['ISO', 'ISO'],
      ['FocalLength', 'Focal Length (mm)'],
      ['Orientation', 'EXIF Orientation'],
      ['ColorSpace', 'Color Space'],
      ['latitude', 'GPS Latitude'],
      ['longitude', 'GPS Longitude'],
    ];
    const fields: ImageExifField[] = [];
    for (const [key, label] of wanted) {
      const val = parsed[key];
      if (val === undefined || val === null || val === '') continue;
      const str =
        val instanceof Date
          ? val.toISOString()
          : typeof val === 'number'
            ? Number(val.toFixed(5)).toString()
            : String(val);
      fields.push({ key, label, value: str });
    }
    return fields;
  } catch {
    return [];
  }
}

async function rasterizeBlobViaCanvas(
  blob: Blob
): Promise<{ width: number; height: number; rgba: Uint8ClampedArray; previewUrl: string }> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  } catch {
    bmp = await createImageBitmap(blob);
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
    throw new Error('2D Canvas context unavailable for image decoding.');
  }
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
  const previewUrl = URL.createObjectURL(blob);
  return { width, height, rgba, previewUrl };
}

export async function decodeStudioImageFile(file: File): Promise<DecodedStudioImage> {
  const valid = validateExtendedImageFile(file);
  if (!valid.valid) throw new Error(valid.reason);

  const buf = await file.arrayBuffer();
  const bytes = new Uint8Array(buf);
  const sniffed = sniffImageMagic(bytes.subarray(0, Math.min(bytes.length, 4096)), file.name, file.type.toLowerCase());
  const format = (sniffed?.format ?? file.name.split('.').pop()?.toLowerCase() ?? 'png') as ExtendedImageInputFormat;
  const formatLabel = sniffed?.label ?? format.toUpperCase();
  const rawColorMetadata = extractColorMetadata(bytes, file.type.toLowerCase());
  const exifFields = await extractExifSummary(file);

  if (format === 'tiff') {
    const ifds = UTIF.decode(buf);
    if (!ifds.length) throw new Error('TIFF file contained no image directories (IFDs).');
    UTIF.decodeImage(buf, ifds[0]);
    const rgba8 = UTIF.toRGBA8(ifds[0]);
    const w = ifds[0].width;
    const h = ifds[0].height;
    const rgba = new Uint8ClampedArray(rgba8.buffer, rgba8.byteOffset, rgba8.byteLength);
    const previewUrl = await rgbaToObjectUrl(new Uint8ClampedArray(rgba), w, h);
    return {
      file,
      filename: file.name,
      detectedFormat: 'tiff',
      formatLabel,
      mimeType: 'image/tiff',
      width: w,
      height: h,
      rgba: new Uint8ClampedArray(rgba),
      hasAlpha: hasAlphaTransparency(rgba),
      isAnimated: false,
      originalUrl: previewUrl,
      rawColorMetadata,
      exifFields,
    };
  }

  if (format === 'svg') {
    const rawSvg = new TextDecoder('utf-8').decode(bytes);
    const safeSvg = sanitizeSvgMarkup(rawSvg);
    const svgBlob = new Blob([safeSvg], { type: 'image/svg+xml' });
    const url = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Failed to rasterize SVG markup.'));
        el.src = url;
      });
      const width = Math.max(1, img.naturalWidth || 1024);
      const height = Math.max(1, img.naturalHeight || 1024);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas 2D unavailable for SVG rasterization.');
      ctx.clearRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const rgba = new Uint8ClampedArray(ctx.getImageData(0, 0, width, height).data);
      const pngUrl = await rgbaToObjectUrl(rgba, width, height);
      return {
        file,
        filename: file.name,
        detectedFormat: 'svg',
        formatLabel: 'SVG Vector (Sanitized)',
        mimeType: 'image/svg+xml',
        width,
        height,
        rgba,
        hasAlpha: hasAlphaTransparency(rgba),
        isAnimated: false,
        originalUrl: pngUrl,
        rawColorMetadata,
        exifFields,
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  if (format === 'ico') {
    try {
      const decoded = await rasterizeBlobViaCanvas(file);
      return {
        file,
        filename: file.name,
        detectedFormat: 'ico',
        formatLabel,
        mimeType: 'image/x-icon',
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
        hasAlpha: hasAlphaTransparency(decoded.rgba),
        isAnimated: false,
        originalUrl: decoded.previewUrl,
        rawColorMetadata,
        exifFields,
      };
    } catch {
      const pngBlob = tryExtractBestIcoEntry(bytes);
      if (pngBlob) {
        const decoded = await rasterizeBlobViaCanvas(pngBlob);
        return {
          file,
          filename: file.name,
          detectedFormat: 'ico',
          formatLabel,
          mimeType: 'image/x-icon',
          width: decoded.width,
          height: decoded.height,
          rgba: decoded.rgba,
          hasAlpha: hasAlphaTransparency(decoded.rgba),
          isAnimated: false,
          originalUrl: decoded.previewUrl,
          rawColorMetadata,
          exifFields,
        };
      }
      throw new Error('Could not decode ICO icon file.');
    }
  }

  if (format === 'bmp') {
    try {
      const decoded = await rasterizeBlobViaCanvas(file);
      return {
        file,
        filename: file.name,
        detectedFormat: 'bmp',
        formatLabel,
        mimeType: 'image/bmp',
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
        hasAlpha: hasAlphaTransparency(decoded.rgba),
        isAnimated: false,
        originalUrl: decoded.previewUrl,
        rawColorMetadata,
        exifFields,
      };
    } catch {
      const fallback = tryDecodeBmpFallback(bytes);
      if (!fallback) throw new Error('Unsupported or compressed BMP bitmap.');
      const previewUrl = await rgbaToObjectUrl(fallback.rgba, fallback.width, fallback.height);
      return {
        file,
        filename: file.name,
        detectedFormat: 'bmp',
        formatLabel,
        mimeType: 'image/bmp',
        width: fallback.width,
        height: fallback.height,
        rgba: fallback.rgba,
        hasAlpha: hasAlphaTransparency(fallback.rgba),
        isAnimated: false,
        originalUrl: previewUrl,
        rawColorMetadata,
        exifFields,
      };
    }
  }

  if (format === 'heic') {
    try {
      const decoded = await rasterizeBlobViaCanvas(file);
      return {
        file,
        filename: file.name,
        detectedFormat: 'heic',
        formatLabel,
        mimeType: 'image/heic',
        width: decoded.width,
        height: decoded.height,
        rgba: decoded.rgba,
        hasAlpha: hasAlphaTransparency(decoded.rgba),
        isAnimated: false,
        originalUrl: decoded.previewUrl,
        rawColorMetadata,
        exifFields,
      };
    } catch {
      throw new Error(
        'HEIC/HEIF cannot be decoded because this browser lacks native OS HEVC image decoding. Convert to PNG/JPG on your device or open in Safari on macOS.'
      );
    }
  }

  // Standard PNG, JPEG, WebP, AVIF, GIF
  const decoded = await rasterizeBlobViaCanvas(file);
  const animatedMime =
    format === 'gif'
      ? 'image/gif'
      : format === 'webp'
        ? 'image/webp'
        : format === 'png'
          ? 'image/png'
          : null;
  const frames = animatedMime ? await decodeFramesWithImageDecoder(file, animatedMime) : null;

  return {
    file,
    filename: file.name,
    detectedFormat: format,
    formatLabel,
    mimeType: file.type.toLowerCase() || `image/${format}`,
    width: decoded.width,
    height: decoded.height,
    rgba: decoded.rgba,
    hasAlpha: hasAlphaTransparency(decoded.rgba),
    frames: frames ?? undefined,
    isAnimated: Boolean(frames && frames.length > 1),
    originalUrl: decoded.previewUrl,
    rawColorMetadata,
    exifFields,
  };
}

export function cropRgbaRegion(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  crop: ImageCropRect
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const x = Math.max(0, Math.min(srcW - 1, Math.round(crop.x)));
  const y = Math.max(0, Math.min(srcH - 1, Math.round(crop.y)));
  const w = Math.max(1, Math.min(srcW - x, Math.round(crop.width)));
  const h = Math.max(1, Math.min(srcH - y, Math.round(crop.height)));
  if (x === 0 && y === 0 && w === srcW && h === srcH) {
    return { rgba: new Uint8ClampedArray(src), width: srcW, height: srcH };
  }
  const out = new Uint8ClampedArray(w * h * 4);
  const rowBytes = w * 4;
  for (let row = 0; row < h; row++) {
    const srcStart = ((y + row) * srcW + x) * 4;
    out.set(src.subarray(srcStart, srcStart + rowBytes), row * rowBytes);
  }
  return { rgba: out, width: w, height: h };
}

export function rotateAndFlipRgba(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  rotateDeg = 0,
  flipH = false,
  flipV = false
): { rgba: Uint8ClampedArray; width: number; height: number } {
  const normDeg = ((rotateDeg % 360) + 360) % 360;
  if (normDeg === 0 && !flipH && !flipV) {
    return { rgba: new Uint8ClampedArray(src), width, height };
  }

  // Exact lossless pixel transpose for right angles + flips
  if (normDeg === 0 || normDeg === 90 || normDeg === 180 || normDeg === 270) {
    const swapDims = normDeg === 90 || normDeg === 270;
    const dstW = swapDims ? height : width;
    const dstH = swapDims ? width : height;
    const out = new Uint8ClampedArray(dstW * dstH * 4);

    for (let sy = 0; sy < height; sy++) {
      for (let sx = 0; sx < width; sx++) {
        const fx = flipH ? width - 1 - sx : sx;
        const fy = flipV ? height - 1 - sy : sy;
        let dx = fx;
        let dy = fy;
        if (normDeg === 90) {
          dx = height - 1 - fy;
          dy = fx;
        } else if (normDeg === 180) {
          dx = width - 1 - fx;
          dy = height - 1 - fy;
        } else if (normDeg === 270) {
          dx = fy;
          dy = width - 1 - fx;
        }
        const si = (sy * width + sx) * 4;
        const di = (dy * dstW + dx) * 4;
        out[di] = src[si];
        out[di + 1] = src[si + 1];
        out[di + 2] = src[si + 2];
        out[di + 3] = src[si + 3];
      }
    }
    return { rgba: out, width: dstW, height: dstH };
  }

  // Arbitrary rotation via bilinear canvas resampling preserving full rotated bounds
  const rad = (normDeg * Math.PI) / 180;
  const cos = Math.abs(Math.cos(rad));
  const sin = Math.abs(Math.sin(rad));
  const dstW = Math.max(1, Math.ceil(width * cos + height * sin));
  const dstH = Math.max(1, Math.ceil(width * sin + height * cos));

  const srcCanvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : document.createElement('canvas');
  srcCanvas.width = width;
  srcCanvas.height = height;
  const srcCtx = srcCanvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  srcCtx.putImageData(new ImageData(new Uint8ClampedArray(src), width, height), 0, 0);

  const dstCanvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(dstW, dstH)
      : document.createElement('canvas');
  dstCanvas.width = dstW;
  dstCanvas.height = dstH;
  const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D;
  dstCtx.translate(dstW / 2, dstH / 2);
  dstCtx.rotate(rad);
  dstCtx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  dstCtx.drawImage(srcCanvas as CanvasImageSource, -width / 2, -height / 2);
  const out = new Uint8ClampedArray(dstCtx.getImageData(0, 0, dstW, dstH).data);
  return { rgba: out, width: dstW, height: dstH };
}

export function applyImageEnhancementFilters(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  adj: Partial<ImageAdjustments>
): Uint8ClampedArray {
  const {
    brightness = 0,
    contrast = 0,
    saturation = 0,
    gamma = 1,
    denoiseAmount = 0,
    sharpenAmount = 0,
  } = adj;

  const hasColorAdj =
    brightness !== 0 || contrast !== 0 || saturation !== 0 || Math.abs(gamma - 1) > 0.01;
  if (!hasColorAdj && denoiseAmount <= 0 && sharpenAmount <= 0) {
    return new Uint8ClampedArray(src);
  }

  let work = new Uint8ClampedArray(src);

  // Fast 3x3 edge-preserving bilateral smooth for denoising
  if (denoiseAmount > 0) {
    const out = new Uint8ClampedArray(work.length);
    const sigmaRange = 12 + (denoiseAmount / 100) * 34;
    const invTwoSigma2 = 1 / (2 * sigmaRange * sigmaRange);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const ci = (y * width + x) * 4;
        const cr = work[ci];
        const cg = work[ci + 1];
        const cb = work[ci + 2];
        let sr = 0;
        let sg = 0;
        let sb = 0;
        let sw = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = Math.max(0, Math.min(height - 1, y + dy));
          for (let dx = -1; dx <= 1; dx++) {
            const xx = Math.max(0, Math.min(width - 1, x + dx));
            const ni = (yy * width + xx) * 4;
            const dr = work[ni] - cr;
            const dg = work[ni + 1] - cg;
            const db = work[ni + 2] - cb;
            const dist2 = dr * dr + dg * dg + db * db;
            const w = Math.exp(-dist2 * invTwoSigma2) * (dx === 0 && dy === 0 ? 1.5 : 1);
            sr += work[ni] * w;
            sg += work[ni + 1] * w;
            sb += work[ni + 2] * w;
            sw += w;
          }
        }
        out[ci] = Math.round(sr / sw);
        out[ci + 1] = Math.round(sg / sw);
        out[ci + 2] = Math.round(sb / sw);
        out[ci + 3] = work[ci + 3];
      }
    }
    work = out;
  }

  // Unsharp mask crisping
  if (sharpenAmount > 0) {
    const out = new Uint8ClampedArray(work.length);
    const amount = (sharpenAmount / 100) * 1.15;
    for (let y = 0; y < height; y++) {
      const ym1 = Math.max(0, y - 1);
      const yp1 = Math.min(height - 1, y + 1);
      for (let x = 0; x < width; x++) {
        const xm1 = Math.max(0, x - 1);
        const xp1 = Math.min(width - 1, x + 1);
        const ci = (y * width + x) * 4;
        const iL = (y * width + xm1) * 4;
        const iR = (y * width + xp1) * 4;
        const iT = (ym1 * width + x) * 4;
        const iB = (yp1 * width + x) * 4;
        for (let c = 0; c < 3; c++) {
          const avg = (work[iL + c] + work[iR + c] + work[iT + c] + work[iB + c]) * 0.25;
          const v = work[ci + c] + amount * (work[ci + c] - avg);
          out[ci + c] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
        }
        out[ci + 3] = work[ci + 3];
      }
    }
    work = out;
  }

  if (hasColorAdj) {
    const bShift = (brightness / 100) * 76;
    const cFactor = Math.pow((100 + contrast) / 100, 1.4);
    const satMult = Math.max(0, 1 + saturation / 100);
    const invGamma = 1 / Math.max(0.25, Math.min(3, gamma));
    const lut = new Uint8ClampedArray(256);
    for (let i = 0; i < 256; i++) {
      let v = Math.pow(i / 255, invGamma) * 255;
      v = (v - 128) * cFactor + 128 + bShift;
      lut[i] = v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
    }

    for (let i = 0; i < work.length; i += 4) {
      const r0 = lut[work[i]];
      const g0 = lut[work[i + 1]];
      const b0 = lut[work[i + 2]];
      if (Math.abs(satMult - 1) > 0.01) {
        const lum = 0.2126 * r0 + 0.7152 * g0 + 0.0722 * b0;
        const r1 = lum + (r0 - lum) * satMult;
        const g1 = lum + (g0 - lum) * satMult;
        const b1 = lum + (b0 - lum) * satMult;
        work[i] = r1 < 0 ? 0 : r1 > 255 ? 255 : Math.round(r1);
        work[i + 1] = g1 < 0 ? 0 : g1 > 255 ? 255 : Math.round(g1);
        work[i + 2] = b1 < 0 ? 0 : b1 > 255 ? 255 : Math.round(b1);
      } else {
        work[i] = r0;
        work[i + 1] = g0;
        work[i + 2] = b0;
      }
    }
  }

  return work;
}

function extensionForStudioImage(fmt: ImageStudioExportFormat): string {
  switch (fmt) {
    case 'image/jpeg':
      return 'jpg';
    case 'image/webp':
      return 'webp';
    case 'image/avif':
      return 'avif';
    case 'image/gif':
      return 'gif';
    case 'image/apng':
      return 'png';
    default:
      return 'png';
  }
}

function labelForStudioImage(fmt: ImageStudioExportFormat): string {
  switch (fmt) {
    case 'image/jpeg':
      return 'JPEG';
    case 'image/webp':
      return 'WebP';
    case 'image/avif':
      return 'AVIF';
    case 'image/gif':
      return 'GIF';
    case 'image/apng':
      return 'APNG';
    default:
      return 'PNG';
  }
}

export async function processStudioImage(
  decoded: DecodedStudioImage,
  options: ImageTransformOptions
): Promise<ProcessedStudioImageResult> {
  const startedAt = performance.now();
  const warnings: string[] = [];

  const transformSingleFrame = (frameRgba: Uint8ClampedArray): {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
  } => {
    let w = decoded.width;
    let h = decoded.height;
    let cur = frameRgba;

    if (options.crop) {
      const cropped = cropRgbaRegion(cur, w, h, options.crop);
      cur = cropped.rgba;
      w = cropped.width;
      h = cropped.height;
    }

    const rotated = rotateAndFlipRgba(
      cur,
      w,
      h,
      options.rotateDeg ?? 0,
      options.flipH ?? false,
      options.flipV ?? false
    );
    cur = rotated.rgba;
    w = rotated.width;
    h = rotated.height;

    const dstW = options.targetWidth && options.targetWidth > 0 ? Math.round(options.targetWidth) : w;
    const dstH = options.targetHeight && options.targetHeight > 0 ? Math.round(options.targetHeight) : h;
    if (dstW !== w || dstH !== h) {
      cur = lanczosResampleRgba(cur, w, h, dstW, dstH);
      w = dstW;
      h = dstH;
    }

    if (options.adjustments) {
      cur = applyImageEnhancementFilters(cur, w, h, options.adjustments);
    }

    return { rgba: cur, width: w, height: h };
  };

  const primary = transformSingleFrame(decoded.rgba);
  const outW = primary.width;
  const outH = primary.height;
  const sourceHasAlpha = hasAlphaTransparency(primary.rgba);

  const canAnimate =
    decoded.isAnimated &&
    decoded.frames &&
    decoded.frames.length > 1 &&
    (options.targetFormat === 'image/gif' || options.targetFormat === 'image/apng');

  let blob: Blob;
  let transparencyPreserved = true;
  let isAnimatedOutput = false;
  let frameCount = 1;

  if (options.targetFormat === 'image/gif') {
    const encoder = GIFEncoder();
    const maxColors = Math.max(16, Math.min(256, options.gifMaxColors ?? 256));
    const frameList = canAnimate
      ? decoded.frames!.map((f) => ({
          ...transformSingleFrame(f.rgba),
          delayMs: options.gifDelayMs ?? f.delayMs,
        }))
      : [{ rgba: primary.rgba, width: outW, height: outH, delayMs: 0 }];

    frameCount = frameList.length;
    isAnimatedOutput = frameCount > 1;

    for (const f of frameList) {
      const pal = quantize(f.rgba, maxColors, {
        format: sourceHasAlpha ? 'rgba4444' : 'rgb565',
        oneBitAlpha: sourceHasAlpha ? true : false,
      });
      const indexed = applyPalette(
        f.rgba,
        pal,
        sourceHasAlpha ? 'rgba4444' : 'rgb565'
      );
      let transparentIndex = 0;
      let hasTransparentIdx = false;
      if (sourceHasAlpha) {
        for (let p = 0; p < pal.length; p++) {
          if (pal[p][3] === 0) {
            transparentIndex = p;
            hasTransparentIdx = true;
            break;
          }
        }
      }
      encoder.writeFrame(indexed, f.width, f.height, {
        palette: pal,
        delay: f.delayMs,
        repeat: 0,
        transparent: hasTransparentIdx,
        transparentIndex,
        dispose: hasTransparentIdx ? 2 : -1,
      });
    }
    encoder.finish();
    const raw = encoder.bytes();
    const gifCopy = new Uint8Array(raw.byteLength);
    gifCopy.set(raw);
    blob = new Blob([gifCopy], { type: 'image/gif' });
    transparencyPreserved = !sourceHasAlpha || true;
  } else if (options.targetFormat === 'image/apng') {
    const frameList = canAnimate
      ? decoded.frames!.map((f) => ({
          ...transformSingleFrame(f.rgba),
          delayMs: options.gifDelayMs ?? f.delayMs,
        }))
      : [{ rgba: primary.rgba, width: outW, height: outH, delayMs: 0 }];
    frameCount = frameList.length;
    isAnimatedOutput = frameCount > 1;
    const buffers = frameList.map((f) => {
      const copy = new Uint8Array(f.rgba);
      return copy.buffer;
    });
    const delays = frameList.map((f) => f.delayMs);
    const pngBuf = UPNG.encode(
      buffers,
      outW,
      outH,
      options.pngPaletteColors ?? 0,
      delays.length > 1 ? delays : undefined
    );
    blob = new Blob([pngBuf], { type: 'image/png' });
    if (decoded.isAnimated && frameCount === 1) {
      warnings.push('Single-frame static image exported as standard lossless PNG inside APNG container.');
    }
  } else {
    // Static PNG / JPEG / WebP / AVIF
    if (decoded.isAnimated) {
      warnings.push(
        `Source is animated (${decoded.frames?.length ?? 1} frames). Converting to static ${labelForStudioImage(options.targetFormat)} flattened frame 1; select GIF or APNG to keep animation.`
      );
    }

    if (
      options.targetFormat === 'image/png' &&
      options.pngPaletteColors &&
      options.pngPaletteColors >= 16 &&
      options.pngPaletteColors <= 256
    ) {
      const copy = new Uint8Array(primary.rgba);
      let pngBuf = UPNG.encode([copy.buffer], outW, outH, options.pngPaletteColors);
      if (options.preserveMetadata) {
        const metaBytes = await injectPngColorMetadata(new Uint8Array(pngBuf), decoded.rawColorMetadata);
        const mc = new Uint8Array(metaBytes.byteLength);
        mc.set(metaBytes);
        pngBuf = mc.buffer;
      }
      blob = new Blob([pngBuf], { type: 'image/png' });
    } else {
      const concrete = options.targetFormat as ConcreteImageMime;
      if (concrete === 'image/jpeg' && sourceHasAlpha) {
        warnings.push('JPEG does not support alpha transparency; transparent areas were composited over a white background.');
      }
      const encoded = await encodeEnhancedImage({
        rgba: primary.rgba,
        width: outW,
        height: outH,
        format: concrete,
        quality100: options.quality,
        rawMetadata: options.preserveMetadata ? decoded.rawColorMetadata : undefined,
        preferLossless: options.targetFormat === 'image/png',
      });
      blob = encoded.blob;
      transparencyPreserved = !sourceHasAlpha || encoded.transparencyPreserved;
      await verifyAndMeasureImageBlob(
        blob,
        concrete,
        outW,
        outH,
        concrete === 'image/jpeg' && sourceHasAlpha
          ? compositeRgbaOnMatte(primary.rgba, [255, 255, 255])
          : primary.rgba
      );
    }
  }

  if (blob.size <= 0) {
    throw new Error('Image export produced an empty 0-byte file.');
  }

  // Verify decodable dimensions via createImageBitmap on all output formats
  if (typeof createImageBitmap === 'function') {
    const bmp = await createImageBitmap(blob);
    const verifiedW = bmp.width;
    const verifiedH = bmp.height;
    bmp.close();
    if (verifiedW !== outW || verifiedH !== outH) {
      throw new Error(
        `Exported image dimensions (${verifiedW}×${verifiedH}) do not match target (${outW}×${outH}).`
      );
    }
  }

  const ext = extensionForStudioImage(options.targetFormat);
  const dotIdx = decoded.filename.lastIndexOf('.');
  const base = dotIdx > 0 ? decoded.filename.slice(0, dotIdx) : decoded.filename;
  const suffix = options.filenameSuffix ?? '';
  const outputFilename = `${base}${suffix}.${ext}`;

  const previewUrl = URL.createObjectURL(blob);
  const sizeDeltaPercent = Number(
    (((decoded.file.size - blob.size) / Math.max(1, decoded.file.size)) * 100).toFixed(1)
  );

  return {
    originalFilename: decoded.filename,
    outputFilename,
    blob,
    previewUrl,
    originalUrl: decoded.originalUrl,
    originalFormatLabel: decoded.formatLabel,
    outputFormat: options.targetFormat,
    outputFormatLabel: labelForStudioImage(options.targetFormat),
    originalWidth: decoded.width,
    originalHeight: decoded.height,
    outputWidth: outW,
    outputHeight: outH,
    originalSizeBytes: decoded.file.size,
    outputSizeBytes: blob.size,
    sizeDeltaPercent,
    hasAlpha: sourceHasAlpha,
    transparencyPreserved,
    metadataStripped: !options.preserveMetadata,
    isAnimatedOutput,
    frameCount,
    processingTimeMs: Math.round(performance.now() - startedAt),
    warnings,
  };
}

export function sampleRgbaColor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  xCoord: number,
  yCoord: number
): SampledPixelColor {
  const x = Math.max(0, Math.min(width - 1, Math.round(xCoord)));
  const y = Math.max(0, Math.min(height - 1, Math.round(yCoord)));
  const idx = (y * width + x) * 4;
  const r = rgba[idx];
  const g = rgba[idx + 1];
  const b = rgba[idx + 2];
  const a = rgba[idx + 3];

  const hex =
    '#' +
    [r, g, b].map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase() +
    (a < 255 ? a.toString(16).padStart(2, '0').toUpperCase() : '');

  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
    else if (max === gn) h = (bn - rn) / d + 2;
    else h = (rn - gn) / d + 4;
    h *= 60;
  }

  return {
    x,
    y,
    r,
    g,
    b,
    a,
    hex,
    rgbLabel: a < 255 ? `rgba(${r}, ${g}, ${b}, ${(a / 255).toFixed(2)})` : `rgb(${r}, ${g}, ${b})`,
    hslLabel: `hsl(${Math.round(h)}°, ${Math.round(s * 100)}%, ${Math.round(l * 100)}%)`,
  };
}
