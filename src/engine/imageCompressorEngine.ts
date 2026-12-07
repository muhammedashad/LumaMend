import {
  EXPORT_QUALITY_TIERS,
  decodeAnyImageFile,
  encodeEnhancedImage,
  estimateCompressedImageBytes,
  extensionForMime,
  formatLabelForMime,
  lanczosResampleRgba,
  resolveConcreteImageMime,
  rgbaToObjectUrl,
  verifyAndMeasureImageBlob,
  type ConcreteImageMime,
  type DecodedEnhancedImage,
  type EnhancedImageFormat,
  type ExportQualityTier,
} from './imageCodec';
import { formatBytes } from '@/lib/utils';

export type ImageResizeMode = 'original' | 'max-width' | 'scale-pct';

export interface ImageCompressOptions {
  format: EnhancedImageFormat;
  mode: 'quality' | 'target-size';
  qualityTier: ExportQualityTier;
  /** Manual fine slider 10..100 when mode === 'quality' */
  qualityValue: number;
  /** Target file size when mode === 'target-size' */
  targetSizeValue: number;
  targetSizeUnit: 'KB' | 'MB';
  /** Minimum quality floor to avoid unacceptable visual degradation */
  minAcceptableQuality: number;
  resizeMode: ImageResizeMode;
  maxDimensionPx: number;
  scalePercent: number;
}

export interface AdaptiveTrialStep {
  iteration: number;
  quality: number;
  bytes: number;
  psnrDb: number;
}

export interface CompressedImageResult {
  originalFilename: string;
  outputFilename: string;
  blob: Blob;
  previewUrl: string;
  originalWidth: number;
  originalHeight: number;
  outputWidth: number;
  outputHeight: number;
  originalSizeBytes: number;
  outputSizeBytes: number;
  savedBytes: number;
  compressionRatioPercent: number;
  outputMimeType: ConcreteImageMime;
  outputFormatLabel: string;
  appliedQuality: number;
  measuredPsnrDb: number;
  isLossless: boolean;
  transparencyPreserved: boolean;
  targetBytesRequested: number | null;
  targetAchieved: boolean;
  trials: AdaptiveTrialStep[];
  processingTimeMs: number;
  warnings: string[];
}

export function resolveCompressedTargetDimensions(
  srcW: number,
  srcH: number,
  options: Pick<ImageCompressOptions, 'resizeMode' | 'maxDimensionPx' | 'scalePercent'>
): { width: number; height: number } {
  if (options.resizeMode === 'scale-pct') {
    const pct = Math.max(10, Math.min(100, options.scalePercent)) / 100;
    if (pct >= 0.999) return { width: srcW, height: srcH };
    const ratio = srcW / Math.max(1, srcH);
    const width = Math.max(1, Math.round(srcW * pct));
    const height = Math.max(1, Math.round(width / ratio));
    return { width, height };
  }
  if (options.resizeMode === 'max-width') {
    const maxDim = Math.max(128, options.maxDimensionPx);
    if (Math.max(srcW, srcH) <= maxDim) return { width: srcW, height: srcH };
    const scale = maxDim / Math.max(srcW, srcH);
    return {
      width: Math.max(1, Math.round(srcW * scale)),
      height: Math.max(1, Math.round(srcH * scale)),
    };
  }
  return { width: srcW, height: srcH };
}

export function buildCompressedFilename(
  originalName: string,
  ext: string
): string {
  const dotIdx = originalName.lastIndexOf('.');
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  return `${base}_compressed.${ext.replace(/^\./, '')}`;
}

export function estimateSmartCompressedSize(
  decoded: DecodedEnhancedImage,
  options: ImageCompressOptions
): string {
  if (options.mode === 'target-size') {
    const targetBytes =
      options.targetSizeUnit === 'MB'
        ? options.targetSizeValue * 1024 * 1024
        : options.targetSizeValue * 1024;
    return `Target ${formatBytes(targetBytes)}`;
  }
  const dims = resolveCompressedTargetDimensions(decoded.width, decoded.height, options);
  const concrete = resolveConcreteImageMime(options.format, decoded.file);
  return estimateCompressedImageBytes(
    dims.width,
    dims.height,
    concrete,
    options.qualityValue,
    decoded.hasAlpha
  );
}

/**
 * Compresses pre-decoded RGBA pixels (reused by both Smart Image Compressor and Upscale + Compress).
 */
export async function compressRgbaImage(
  params: {
    rgba: Uint8ClampedArray;
    width: number;
    height: number;
    sourceFile: File;
    rawMetadata?: DecodedEnhancedImage['rawMetadata'];
    hasAlpha: boolean;
  },
  options: ImageCompressOptions,
  onProgress?: (pct: number, statusLabel: string) => void
): Promise<CompressedImageResult> {
  const startedAt = performance.now();
  const warnings: string[] = [];

  const targetDims = resolveCompressedTargetDimensions(params.width, params.height, options);
  const workRgba =
    targetDims.width === params.width && targetDims.height === params.height
      ? params.rgba
      : lanczosResampleRgba(
          params.rgba,
          params.width,
          params.height,
          targetDims.width,
          targetDims.height
        );

  const concreteMime = resolveConcreteImageMime(options.format, params.sourceFile);
  if (params.hasAlpha && concreteMime === 'image/jpeg') {
    warnings.push(
      'Source has alpha transparency which JPEG does not support; composited over white matte. Use WebP, AVIF, or PNG to retain transparency.'
    );
  }

  const targetBytesRequested =
    options.mode === 'target-size'
      ? Math.max(
          4096,
          Math.round(
            options.targetSizeValue * (options.targetSizeUnit === 'MB' ? 1024 * 1024 : 1024)
          )
        )
      : null;

  const trials: AdaptiveTrialStep[] = [];
  let chosenQuality = Math.max(
    10,
    Math.min(100, options.qualityValue || EXPORT_QUALITY_TIERS[options.qualityTier].imageQuality)
  );
  let chosenEncoded: Awaited<ReturnType<typeof encodeEnhancedImage>>;
  let chosenPsnr: number;
  let targetAchieved = true;

  if (concreteMime === 'image/png') {
    // PNG is lossless; quality slider cannot shrink losslessly without palette reduction
    onProgress?.(40, 'Encoding lossless PNG...');
    chosenEncoded = await encodeEnhancedImage({
      rgba: workRgba,
      width: targetDims.width,
      height: targetDims.height,
      format: 'image/png',
      quality100: 100,
      rawMetadata: params.rawMetadata,
    });
    const verified = await verifyAndMeasureImageBlob(
      chosenEncoded.blob,
      'image/png',
      targetDims.width,
      targetDims.height,
      workRgba
    );
    chosenQuality = 100;
    chosenPsnr = verified.psnrDb;
    trials.push({
      iteration: 1,
      quality: 100,
      bytes: chosenEncoded.blob.size,
      psnrDb: verified.psnrDb,
    });
    if (targetBytesRequested !== null && chosenEncoded.blob.size > targetBytesRequested) {
      targetAchieved = false;
      warnings.push(
        `PNG is strictly lossless and produced ${formatBytes(chosenEncoded.blob.size)} (above ${formatBytes(
          targetBytesRequested
        )}). Switch output format to AVIF or WebP for strict target-size compression.`
      );
    }
  } else if (targetBytesRequested === null) {
    onProgress?.(45, `Encoding ${formatLabelForMime(concreteMime)} at quality ${chosenQuality}...`);
    chosenEncoded = await encodeEnhancedImage({
      rgba: workRgba,
      width: targetDims.width,
      height: targetDims.height,
      format: concreteMime,
      quality100: chosenQuality,
      rawMetadata: params.rawMetadata,
    });
    const verified = await verifyAndMeasureImageBlob(
      chosenEncoded.blob,
      concreteMime,
      targetDims.width,
      targetDims.height,
      workRgba
    );
    chosenPsnr = verified.psnrDb;
    trials.push({
      iteration: 1,
      quality: chosenQuality,
      bytes: chosenEncoded.blob.size,
      psnrDb: verified.psnrDb,
    });
  } else {
    // Adaptive binary-search compression toward targetBytesRequested with PSNR quality guard
    const minQuality = Math.max(25, Math.min(85, options.minAcceptableQuality));
    const minAcceptablePsnr = 28.0;
    let lo = minQuality;
    let hi = 96;

    interface Candidate {
      q: number;
      encoded: Awaited<ReturnType<typeof encodeEnhancedImage>>;
      psnrDb: number;
    }

    let bestUnderTarget: Candidate | null = null;
    let smallestAcceptable: Candidate | null = null;

    for (let iter = 1; iter <= 6 && lo <= hi; iter++) {
      const q = iter === 1 ? Math.round((lo + hi) * 0.55) : Math.round((lo + hi) * 0.5);
      onProgress?.(
        Math.round((iter / 6) * 85),
        `Adaptive trial ${iter}/6: testing ${formatLabelForMime(concreteMime)} Q${q}...`
      );
      const enc = await encodeEnhancedImage({
        rgba: workRgba,
        width: targetDims.width,
        height: targetDims.height,
        format: concreteMime,
        quality100: q,
        rawMetadata: params.rawMetadata,
      });
      const ver = await verifyAndMeasureImageBlob(
        enc.blob,
        concreteMime,
        targetDims.width,
        targetDims.height,
        workRgba
      );
      trials.push({
        iteration: iter,
        quality: q,
        bytes: enc.blob.size,
        psnrDb: ver.psnrDb,
      });

      const acceptableQuality = q >= minQuality && ver.psnrDb >= minAcceptablePsnr;
      if (acceptableQuality && (!smallestAcceptable || enc.blob.size < smallestAcceptable.encoded.blob.size)) {
        smallestAcceptable = { q, encoded: enc, psnrDb: ver.psnrDb };
      }

      if (enc.blob.size <= targetBytesRequested && acceptableQuality) {
        if (!bestUnderTarget || q > bestUnderTarget.q) {
          bestUnderTarget = { q, encoded: enc, psnrDb: ver.psnrDb };
        }
        // Within 5% of target -> stop early!
        if (enc.blob.size >= targetBytesRequested * 0.92) {
          break;
        }
        lo = q + 2;
      } else {
        hi = q - 2;
      }
    }

    if (bestUnderTarget) {
      chosenEncoded = bestUnderTarget.encoded;
      chosenQuality = bestUnderTarget.q;
      chosenPsnr = bestUnderTarget.psnrDb;
      targetAchieved = true;
    } else if (smallestAcceptable) {
      chosenEncoded = smallestAcceptable.encoded;
      chosenQuality = smallestAcceptable.q;
      chosenPsnr = smallestAcceptable.psnrDb;
      targetAchieved = false;
      warnings.push(
        `Target ${formatBytes(targetBytesRequested)} could not be met above the quality threshold (min Q${minQuality}, ≥28 dB PSNR); exported smallest acceptable output (${formatBytes(
          chosenEncoded.blob.size
        )} at Q${chosenQuality}, ${chosenPsnr} dB). Enable resizing or raise the target size.`
      );
    } else {
      // Fallback encode at minQuality
      chosenQuality = minQuality;
      chosenEncoded = await encodeEnhancedImage({
        rgba: workRgba,
        width: targetDims.width,
        height: targetDims.height,
        format: concreteMime,
        quality100: chosenQuality,
        rawMetadata: params.rawMetadata,
      });
      const ver = await verifyAndMeasureImageBlob(
        chosenEncoded.blob,
        concreteMime,
        targetDims.width,
        targetDims.height,
        workRgba
      );
      chosenPsnr = ver.psnrDb;
      targetAchieved = chosenEncoded.blob.size <= targetBytesRequested;
      if (!targetAchieved) {
        warnings.push(
          `Target ${formatBytes(targetBytesRequested)} requires excessive compression; returned Q${chosenQuality} (${formatBytes(
            chosenEncoded.blob.size
          )}).`
        );
      }
    }
  }

  onProgress?.(95, 'Finalizing verified preview...');
  const previewUrl = URL.createObjectURL(chosenEncoded.blob);
  const ext = extensionForMime(chosenEncoded.mimeType);
  const outputFilename = buildCompressedFilename(params.sourceFile.name, ext);
  const savedBytes = params.sourceFile.size - chosenEncoded.blob.size;
  const compressionRatioPercent =
    params.sourceFile.size > 0
      ? Number((((params.sourceFile.size - chosenEncoded.blob.size) / params.sourceFile.size) * 100).toFixed(1))
      : 0;

  if (chosenEncoded.blob.size > params.sourceFile.size && options.format !== 'image/png') {
    warnings.push(
      `Note: output (${formatBytes(chosenEncoded.blob.size)}) is larger than original (${formatBytes(
        params.sourceFile.size
      )}). Try lowering quality, switching to AVIF, or resizing dimensions.`
    );
  }

  onProgress?.(100, 'Complete');

  return {
    originalFilename: params.sourceFile.name,
    outputFilename,
    blob: chosenEncoded.blob,
    previewUrl,
    originalWidth: params.width,
    originalHeight: params.height,
    outputWidth: targetDims.width,
    outputHeight: targetDims.height,
    originalSizeBytes: params.sourceFile.size,
    outputSizeBytes: chosenEncoded.blob.size,
    savedBytes,
    compressionRatioPercent,
    outputMimeType: chosenEncoded.mimeType,
    outputFormatLabel: formatLabelForMime(chosenEncoded.mimeType),
    appliedQuality: chosenQuality,
    measuredPsnrDb: chosenPsnr,
    isLossless: chosenEncoded.isLossless,
    transparencyPreserved: params.hasAlpha ? chosenEncoded.transparencyPreserved : true,
    targetBytesRequested,
    targetAchieved,
    trials,
    processingTimeMs: Math.round(performance.now() - startedAt),
    warnings,
  };
}

export async function compressImageFile(
  file: File,
  options: ImageCompressOptions,
  onProgress?: (pct: number, statusLabel: string) => void
): Promise<{ result: CompressedImageResult; originalPreviewUrl: string }> {
  const decoded = await decodeAnyImageFile(file);
  const result = await compressRgbaImage(
    {
      rgba: decoded.rgba,
      width: decoded.width,
      height: decoded.height,
      sourceFile: file,
      rawMetadata: decoded.rawMetadata,
      hasAlpha: decoded.hasAlpha,
    },
    options,
    onProgress
  );
  return { result, originalPreviewUrl: decoded.originalUrl };
}

export { rgbaToObjectUrl };
