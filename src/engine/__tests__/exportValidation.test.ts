import { describe, expect, it } from 'vitest';
import {
  parseEncodedImageDimensions,
  validateExportedImageProperties,
} from '../exportValidation';
import { resolveOriginalImageFormat } from '../imagePipeline';

function makeMinimalPngBytes(width: number, height: number): Uint8Array {
  // Valid PNG signature + IHDR chunk header enough to carry exact dimensions
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(out.buffer);
  view.setUint32(8, 13, false); // IHDR length
  out.set([0x49, 0x48, 0x44, 0x52], 12); // "IHDR"
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  out[24] = 8; // bit depth
  out[25] = 6; // RGBA
  return out;
}

describe('Export metadata validation module', () => {
  it('resolves original image export formats accurately', () => {
    expect(resolveOriginalImageFormat(new File(['a'], 'photo.webp', { type: 'image/webp' }))).toBe(
      'image/webp'
    );
    expect(resolveOriginalImageFormat(new File(['a'], 'photo.jpg', { type: 'image/jpeg' }))).toBe(
      'image/jpeg'
    );
    expect(resolveOriginalImageFormat(new File(['a'], 'photo.png', { type: 'image/png' }))).toBe(
      'image/png'
    );
  });

  it('parses PNG, WebP VP8L, and JPEG SOF dimensions accurately from headers', () => {
    const pngDims = parseEncodedImageDimensions(makeMinimalPngBytes(1529, 2048), 'image/png');
    expect(pngDims).toEqual({ width: 1529, height: 2048 });

    // WebP VP8L header
    const webp = new Uint8Array(30);
    webp.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
    webp.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
    webp.set([0x56, 0x50, 0x38, 0x4c], 12); // VP8L
    const wMinus1 = 1200 - 1;
    const hMinus1 = 900 - 1;
    const packed = wMinus1 | (hMinus1 << 14);
    webp[21] = packed & 0xff;
    webp[22] = (packed >> 8) & 0xff;
    webp[23] = (packed >> 16) & 0xff;
    webp[24] = (packed >> 24) & 0xff;
    expect(parseEncodedImageDimensions(webp, 'image/webp')).toEqual({
      width: 1200,
      height: 900,
    });

    // JPEG SOF0 header
    const jpg = new Uint8Array([
      0xff, 0xd8,
      0xff, 0xc0, 0x00, 0x0b, 0x08,
      0x04, 0x38, // height 1080
      0x07, 0x80, // width 1920
      0x03,
    ]);
    expect(parseEncodedImageDimensions(jpg, 'image/jpeg')).toEqual({
      width: 1920,
      height: 1080,
    });
  });

  it('validates lossless PNG metadata, dimension equality, and bit-exact outside regions', async () => {
    const w = 16;
    const h = 16;
    const src = new Uint8ClampedArray(w * h * 4);
    src.fill(140);
    const cleaned = new Uint8ClampedArray(src);
    // Modify only inside ROI (4..10, 4..10)
    const roiIdx = (6 * w + 6) * 4;
    cleaned[roiIdx] = 90;
    cleaned[roiIdx + 1] = 90;
    cleaned[roiIdx + 2] = 90;

    const pngBytes = makeMinimalPngBytes(w, h);
    const blob = new Blob([pngBytes as unknown as BlobPart], { type: 'image/png' });

    const res = await validateExportedImageProperties({
      blob,
      expectedFormat: 'image/png',
      expectedWidth: w,
      expectedHeight: h,
      sourceRgba: src,
      cleanedRgba: cleaned,
      appliedRegion: { x: 4, y: 4, width: 6, height: 6 },
      roiMarginPx: 0,
    });

    expect(res.valid).toBe(true);
    expect(res.verifiedWidth).toBe(16);
    expect(res.verifiedHeight).toBe(16);
    expect(res.outsidePixelsChanged).toBe(0);
    expect(res.roiPixelsChanged).toBe(1);
    expect(res.isLosslessVerified).toBe(true);
  });

  it('rejects empty blobs, dimension mismatches, and unintended outside pixel edits in PNG lossless mode', async () => {
    const w = 8;
    const h = 8;
    const src = new Uint8ClampedArray(w * h * 4);
    const cleaned = new Uint8ClampedArray(src);

    await expect(
      validateExportedImageProperties({
        blob: new Blob([], { type: 'image/png' }),
        expectedFormat: 'image/png',
        expectedWidth: w,
        expectedHeight: h,
        sourceRgba: src,
        cleanedRgba: cleaned,
        appliedRegion: { x: 2, y: 2, width: 3, height: 3 },
      })
    ).rejects.toThrow(/empty/i);

    await expect(
      validateExportedImageProperties({
        blob: new Blob([makeMinimalPngBytes(6, 8) as unknown as BlobPart], { type: 'image/png' }),
        expectedFormat: 'image/png',
        expectedWidth: w,
        expectedHeight: h,
        sourceRgba: src,
        cleanedRgba: cleaned,
        appliedRegion: { x: 2, y: 2, width: 3, height: 3 },
      })
    ).rejects.toThrow(/dimension mismatch/i);

    // Unexpected outside change
    cleaned[0] = 250;
    await expect(
      validateExportedImageProperties({
        blob: new Blob([makeMinimalPngBytes(w, h) as unknown as BlobPart], { type: 'image/png' }),
        expectedFormat: 'image/png',
        expectedWidth: w,
        expectedHeight: h,
        sourceRgba: src,
        cleanedRgba: cleaned,
        appliedRegion: { x: 4, y: 4, width: 3, height: 3 },
        roiMarginPx: 0,
      })
    ).rejects.toThrow(/pixel integrity/i);
  });
});
