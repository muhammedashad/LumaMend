import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import {
  WATERMARK_PROFILES,
  applyForwardWatermarkComposite,
  computeCornerRegion,
} from '../profiles';
import {
  detectWatermark,
  detectWatermarkAcrossFrames,
  reconstructFullImage,
} from '../reverseAlpha';
import { extractColorMetadata, injectPngColorMetadata } from '../pngMetadata';
import { validateImageFile } from '../imagePipeline';
import { validateVideoFile } from '../videoPipeline';
import { buildCleanedFilename } from '../../lib/utils';

function makeCheckerScene(width: number, height: number, offset = 0): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const diag = Math.sin((x + y + offset) * 0.05) * 40;
      rgba[idx] = Math.max(18, Math.min(205, Math.round(72 + (x / width) * 60 + diag)));
      rgba[idx + 1] = Math.max(18, Math.min(205, Math.round(85 + (y / height) * 50 - diag * 0.5)));
      rgba[idx + 2] = Math.max(18, Math.min(205, Math.round(115 + diag * 0.3)));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('File validation, multi-corner detection, metadata & ZIP packaging', () => {
  it('validates supported image and video formats and rejects invalid/empty inputs', () => {
    const validPng = new File([new Uint8Array([1, 2, 3])], 'flow.png', { type: 'image/png' });
    const validJpg = new File([new Uint8Array([1, 2, 3])], 'flow.jpeg', { type: 'image/jpeg' });
    const validWebp = new File([new Uint8Array([1, 2, 3])], 'flow.webp', { type: 'image/webp' });
    const badImg = new File([new Uint8Array([1, 2, 3])], 'doc.pdf', { type: 'application/pdf' });
    const emptyPng = new File([], 'empty.png', { type: 'image/png' });

    expect(validateImageFile(validPng).valid).toBe(true);
    expect(validateImageFile(validJpg).valid).toBe(true);
    expect(validateImageFile(validWebp).valid).toBe(true);
    expect(validateImageFile(badImg).valid).toBe(false);
    expect(validateImageFile(emptyPng).valid).toBe(false);

    const validMp4 = new File([new Uint8Array([1, 2, 3])], 'omni.mp4', { type: 'video/mp4' });
    const validMov = new File([new Uint8Array([1, 2, 3])], 'omni.mov', { type: 'video/quicktime' });
    const validWebm = new File([new Uint8Array([1, 2, 3])], 'omni.webm', { type: 'video/webm' });
    const badVid = new File([new Uint8Array([1, 2, 3])], 'clip.avi', { type: 'video/x-msvideo' });

    expect(validateVideoFile(validMp4).valid).toBe(true);
    expect(validateVideoFile(validMov).valid).toBe(true);
    expect(validateVideoFile(validWebm).valid).toBe(true);
    expect(validateVideoFile(badVid).valid).toBe(false);
  });

  it('detects and reconstructs Veo wordmark in top-right and bottom-left corners', () => {
    const w = 800;
    const h = 450;
    const profile = WATERMARK_PROFILES['flow-veo-wordmark'];
    const mask = profile.buildMask(profile.defaultWidth, profile.defaultHeight);

    for (const corner of ['top-right', 'bottom-left'] as const) {
      const clean = makeCheckerScene(w, h, corner === 'top-right' ? 5 : 25);
      const region = computeCornerRegion(w, h, profile, corner, 1.0);
      const watermarked = applyForwardWatermarkComposite(clean, w, h, mask, region, 1.0);
      const det = detectWatermark(watermarked, w, h, 'auto');

      expect(det.status).toBe('detected-validated');
      expect(det.selectedVariant).toBe('flow-veo-wordmark');
      expect(det.candidates[0]?.corner).toBe(corner);

      const rec = reconstructFullImage(
        watermarked,
        w,
        h,
        {
          variantId: 'auto',
          anchor: corner,
          offsetX: 0,
          offsetY: 0,
          scale: det.scale,
          alphaGain: det.recommendedAlphaGain,
          maxAlphaClamp: 0.95,
          edgeDeringing: 0,
          blendingSpace: 'srgb',
        },
        det
      );
      expect(rec.metrics.validatedRecovery).toBe(true);
      expect(rec.metrics.outsidePreservationRate).toBe(100);
    }
  });

  it('extracts JPEG APP2 ICC color profile payloads accurately', () => {
    const iccBytes = new Uint8Array([10, 20, 30, 40, 50, 60]);
    const header = new TextEncoder().encode('ICC_PROFILE\0');
    const segPayloadLen = 2 + header.length + 2 + iccBytes.length;
    const jpeg = new Uint8Array(2 + 2 + segPayloadLen + 2);
    jpeg[0] = 0xff;
    jpeg[1] = 0xd8; // SOI
    jpeg[2] = 0xff;
    jpeg[3] = 0xe2; // APP2
    jpeg[4] = (segPayloadLen >> 8) & 0xff;
    jpeg[5] = segPayloadLen & 0xff;
    jpeg.set(header, 6);
    jpeg[6 + header.length] = 1; // seq 1
    jpeg[7 + header.length] = 1; // total 1
    jpeg.set(iccBytes, 8 + header.length);
    jpeg[jpeg.length - 2] = 0xff;
    jpeg[jpeg.length - 1] = 0xd9; // EOI

    const extracted = extractColorMetadata(jpeg, 'image/jpeg');
    expect(extracted.report.iccProfilePresent).toBe(true);
    expect(extracted.report.iccProfileBytes).toEqual(iccBytes);
  });

  it('recovers non-standard scale (1.12x) across multi-frame motion sequence', () => {
    const w = 720;
    const h = 480;
    const profile = WATERMARK_PROFILES['flow-omni-sparkle-48'];
    const sw = Math.round(profile.defaultWidth * 1.12);
    const sh = Math.round(profile.defaultHeight * 1.12);
    const mask = profile.buildMask(sw, sh);
    const region = computeCornerRegion(w, h, profile, 'bottom-right', 1.12);

    const frames = [0, 40, 80, 120].map((offset) => {
      const clean = makeCheckerScene(w, h, offset);
      return {
        rgba: applyForwardWatermarkComposite(clean, w, h, mask, region, 0.92),
        width: w,
        height: h,
      };
    });

    const det = detectWatermarkAcrossFrames(frames, 'auto');
    expect(det.status).toBe('detected-validated');
    expect(Math.abs(det.scale - 1.12)).toBeLessThanOrEqual(0.15);
  });

  it('packages batch cleaned filenames into a valid ZIP archive', async () => {
    const zip = new JSZip();
    const imgName = buildCleanedFilename('render_01.png', 'png');
    const vidName = buildCleanedFilename('clip_02.mp4', 'mp4');
    zip.file(imgName, new Uint8Array([137, 80, 78, 71]));
    zip.file(vidName, new Uint8Array([0, 0, 0, 24]));

    const archiveBytes = await zip.generateAsync({ type: 'uint8array' });
    const reopened = await JSZip.loadAsync(archiveBytes);
    expect(Object.keys(reopened.files)).toContain('render_01_cleaned.png');
    expect(Object.keys(reopened.files)).toContain('clip_02_cleaned.mp4');
  });

  it('injects large (>64KB) ICC profiles into PNG iCCP chunks without stream deadlock', async () => {
    // Construct a minimal valid PNG (8-byte sig + 25-byte IHDR + 12-byte IEND)
    const minimalPng = new Uint8Array([
      137, 80, 78, 71, 13, 10, 26, 10,
      0, 0, 0, 13, 73, 72, 68, 82,
      0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0,
      31, 21, 196, 137,
      0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
    ]);
    // 128 KB high-entropy payload triggers CompressionStream readable/writable backpressure if unpiped
    const largeIcc = new Uint8Array(128 * 1024);
    for (let i = 0; i < largeIcc.length; i++) {
      largeIcc[i] = ((i * 73) ^ (i >> 5)) & 0xff;
    }

    const injected = await injectPngColorMetadata(minimalPng, {
      report: {
        iccProfilePresent: true,
        iccProfileName: 'Large-Test-ICC',
        iccProfileBytes: largeIcc,
        colorSpaceDescription: 'Custom ICC',
      },
      pngChunks: {},
    });

    const parsed = extractColorMetadata(injected, 'image/png');
    expect(parsed.report.iccProfilePresent).toBe(true);
    expect(parsed.report.iccProfileName).toContain('LUMAMEND-ICC');
    expect(parsed.pngChunks.iccpChunkData).toBeDefined();
  });
});
