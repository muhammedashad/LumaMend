import { extractColorMetadata, injectPngColorMetadata } from './pngMetadata';
import { detectWatermark } from './reverseAlpha';
import { reconstructHybridImage } from './hybridPipeline';
import { validateExportedImageProperties } from './exportValidation';
import type {
  ColorMetadataReport,
  ReconstructionMetrics,
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkRegion,
} from './types';
import { buildCleanedFilename } from '@/lib/utils';

export type ImageExportFormat = 'image/png' | 'image/webp' | 'image/jpeg';

export function resolveOriginalImageFormat(file: File): ImageExportFormat {
  const mime = file.type.toLowerCase();
  if (mime === 'image/webp' || /\.webp$/i.test(file.name)) return 'image/webp';
  if (mime === 'image/jpeg' || mime === 'image/jpg' || /\.jpe?g$/i.test(file.name)) {
    return 'image/jpeg';
  }
  return 'image/png';
}

export interface DecodedImageContext {
  file: File;
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
  originalUrl: string;
  colorMetadata: ColorMetadataReport;
  rawExtractedMetadata: ReturnType<typeof extractColorMetadata>;
}

export interface ImageInspectionReport {
  originalFilename: string;
  outputFilename: string;
  originalFormat: string;
  outputFormat: ImageExportFormat;
  originalSizeBytes: number;
  outputSizeBytes: number;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  dimensionsExactMatch: boolean;
  aspectRatioPreserved: boolean;
  isLosslessExport: boolean;
  outsidePixelsUntouched: number;
  roiPixelsChanged: number;
  colorMetadata: ColorMetadataReport;
  detection: WatermarkDetectionResult;
  reconstruction: ReconstructionMetrics;
  appliedRegion: WatermarkRegion;
  warnings: string[];
}

export interface ProcessedImageResult {
  blob: Blob;
  url: string;
  cleanedRgba: Uint8ClampedArray;
  report: ImageInspectionReport;
}

const ACCEPTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp']);
const ACCEPTED_IMAGE_EXT = /\.(png|jpe?g|webp)$/i;

export function validateImageFile(file: File): { valid: boolean; reason?: string } {
  const mime = file.type.toLowerCase();
  if (!ACCEPTED_IMAGE_MIME.has(mime) && !ACCEPTED_IMAGE_EXT.test(file.name)) {
    return {
      valid: false,
      reason: `Unsupported image format "${file.name}". Supported formats: PNG, JPG, JPEG, WebP.`,
    };
  }
  if (file.size === 0) {
    return { valid: false, reason: 'File is empty (0 bytes).' };
  }
  return { valid: true };
}

export async function decodeImageFile(file: File): Promise<DecodedImageContext> {
  const validation = validateImageFile(file);
  if (!validation.valid) {
    throw new Error(validation.reason);
  }

  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const rawExtractedMetadata = extractColorMetadata(bytes, file.type.toLowerCase());

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none' });
  } catch {
    bitmap = await createImageBitmap(file);
  }

  const width = bitmap.width;
  const height = bitmap.height;

  const canvas =
    typeof OffscreenCanvas !== 'undefined'
      ? new OffscreenCanvas(width, height)
      : document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d', { willReadFrequently: true }) as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) {
    bitmap.close();
    throw new Error('Browser 2D Canvas context is unavailable.');
  }

  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();

  const imgData = ctx.getImageData(0, 0, width, height);
  const originalUrl = URL.createObjectURL(file);

  return {
    file,
    width,
    height,
    rgba: new Uint8ClampedArray(imgData.data),
    originalUrl,
    colorMetadata: rawExtractedMetadata.report,
    rawExtractedMetadata,
  };
}

export function analyzeImageWatermark(
  ctx: DecodedImageContext,
  preferredVariant: WatermarkCalibration['variantId'] = 'auto'
): WatermarkDetectionResult {
  return detectWatermark(ctx.rgba, ctx.width, ctx.height, preferredVariant);
}

async function encodeRgbaToBlob(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  format: ImageExportFormat,
  rawExtractedMetadata: ReturnType<typeof extractColorMetadata>
): Promise<{ blob: Blob; iccInjected: boolean }> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Unable to create export canvas context.');

  const imageData = new ImageData(new Uint8ClampedArray(rgba), width, height);
  ctx.putImageData(imageData, 0, 0);

  const quality = format === 'image/png' ? undefined : format === 'image/webp' ? 1.0 : 0.98;
  const rawBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) => (b && b.size > 0 ? resolve(b) : reject(new Error(`Browser failed to encode ${format}.`))),
      format,
      quality
    );
  });

  if (format === 'image/png') {
    const rawBytes = new Uint8Array(await rawBlob.arrayBuffer());
    const withMetadata = await injectPngColorMetadata(rawBytes, rawExtractedMetadata);
    const outCopy = new Uint8Array(withMetadata.byteLength);
    outCopy.set(withMetadata);
    const pngBlob = new Blob([outCopy], { type: 'image/png' });
    if (pngBlob.size === 0) {
      throw new Error('Exported PNG blob is empty (0 bytes).');
    }
    const iccInjected = withMetadata.byteLength !== rawBytes.byteLength;
    return {
      blob: pngBlob,
      iccInjected,
    };
  }

  return { blob: rawBlob, iccInjected: false };
}

export async function processDecodedImage(
  decoded: DecodedImageContext,
  calibration: WatermarkCalibration,
  detection: WatermarkDetectionResult,
  exportFormat: ImageExportFormat = 'image/png',
  onPhase?: (phase: 'processing' | 'finalizing') => void
): Promise<ProcessedImageResult> {
  const hasManualBrush = Boolean(
    calibration.manualBrushMask && calibration.manualBrushMask.addMask.some((v) => v > 0)
  );
  if (
    detection.status === 'unsupported-or-not-found' &&
    calibration.variantId === 'auto' &&
    !calibration.forceApply &&
    !hasManualBrush
  ) {
    throw new Error(
      'No validated watermark pattern was detected automatically. Choose a specific profile under Manual Calibration, paint the watermark with the Manual Mask Brush, or enable "Force Calibrated Reconstruction".'
    );
  }

  onPhase?.('processing');
  const reconstructed = await reconstructHybridImage(
    decoded.rgba,
    decoded.width,
    decoded.height,
    calibration,
    detection
  );

  onPhase?.('finalizing');
  const { blob } = await encodeRgbaToBlob(
    reconstructed.outputRgba,
    decoded.width,
    decoded.height,
    exportFormat,
    decoded.rawExtractedMetadata
  );

  const exportValidation = await validateExportedImageProperties({
    blob,
    expectedFormat: exportFormat,
    expectedWidth: decoded.width,
    expectedHeight: decoded.height,
    sourceRgba: decoded.rgba,
    cleanedRgba: reconstructed.outputRgba,
    appliedRegion: reconstructed.region,
  });

  const ext = exportFormat === 'image/png' ? 'png' : exportFormat === 'image/webp' ? 'webp' : 'jpg';
  const outputFilename = buildCleanedFilename(decoded.file.name, ext);
  const url = URL.createObjectURL(blob);

  const warnings = [...reconstructed.metrics.warnings, ...exportValidation.warnings];
  if (exportFormat !== 'image/png') {
    warnings.push(
      `Exported as ${ext.toUpperCase()} — browser ${ext.toUpperCase()} canvas encoding applies lossy quantization. Switch to Lossless PNG for exact pixel preservation.`
    );
  }
  if (decoded.colorMetadata.iccProfilePresent && exportFormat !== 'image/png') {
    warnings.push('Original embedded ICC color profile could not be attached to non-PNG export.');
  }

  const report: ImageInspectionReport = {
    originalFilename: decoded.file.name,
    outputFilename,
    originalFormat: decoded.file.type || 'Unknown',
    outputFormat: exportFormat,
    originalSizeBytes: decoded.file.size,
    outputSizeBytes: exportValidation.blobSizeBytes,
    originalWidth: decoded.width,
    originalHeight: decoded.height,
    outputWidth: exportValidation.verifiedWidth,
    outputHeight: exportValidation.verifiedHeight,
    dimensionsExactMatch:
      exportValidation.verifiedWidth === decoded.width &&
      exportValidation.verifiedHeight === decoded.height,
    aspectRatioPreserved: exportValidation.aspectRatioPreserved,
    isLosslessExport: exportValidation.isLosslessVerified,
    outsidePixelsUntouched: exportValidation.outsidePixelsUntouched,
    roiPixelsChanged: exportValidation.roiPixelsChanged,
    colorMetadata: decoded.colorMetadata,
    detection,
    reconstruction: reconstructed.metrics,
    appliedRegion: reconstructed.region,
    warnings,
  };

  return {
    blob,
    url,
    cleanedRgba: reconstructed.outputRgba,
    report,
  };
}
