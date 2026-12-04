import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectWatermark, reconstructFullImage } from '../reverseAlpha';
import { buildWatermarkMaskLayers, detectOutlineWatermark } from '../maskDetector';
import { reconstructHybridImage } from '../hybridPipeline';
import { inspectReconstructionQuality } from '../harmonizer';
import {
  WATERMARK_PROFILES,
  applyForwardWatermarkComposite,
} from '../profiles';

function decodePngToRgba(filePath: string): { width: number; height: number; rgba: Uint8ClampedArray } {
  const buf = fs.readFileSync(filePath);
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat: Buffer[] = [];
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp + 1;
  const pixels = Buffer.alloc(width * height * bpp);
  const paeth = (a: number, b: number, c: number) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const f = raw[y * stride];
    const rIn = y * stride + 1;
    const rOut = y * width * bpp;
    for (let x = 0; x < width * bpp; x++) {
      const val = raw[rIn + x];
      const a = x >= bpp ? pixels[rOut + x - bpp] : 0;
      const b = y > 0 ? pixels[rOut - width * bpp + x] : 0;
      const c = x >= bpp && y > 0 ? pixels[rOut - width * bpp + x - bpp] : 0;
      pixels[rOut + x] =
        f === 1
          ? (val + a) & 255
          : f === 2
            ? (val + b) & 255
            : f === 3
              ? (val + ((a + b) >> 1)) & 255
              : f === 4
                ? (val + paeth(a, b, c)) & 255
                : val;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0, j = 0; i < width * height; i++, j += bpp) {
    rgba[i * 4] = pixels[j];
    rgba[i * 4 + 1] = pixels[j + 1];
    rgba[i * 4 + 2] = pixels[j + 2];
    rgba[i * 4 + 3] = bpp === 4 ? pixels[j + 3] : 255;
  }
  return { width, height, rgba };
}

const realPngPath = path.resolve(
  import.meta.dirname,
  '../../../test-assets/Gemini_Generated_Image_o80srpo80srpo80s.png'
);

describe.skipIf(!fs.existsSync(realPngPath))('Real supplied National Day image QA', () => {
  it('detects and cleans Gemini_Generated_Image_o80srpo80srpo80s.png (1792x2400) and 1529x2048 scale', () => {
    const { width, height, rgba } = decodePngToRgba(realPngPath);
    expect(width).toBe(1792);
    expect(height).toBe(2400);

    const det1 = detectWatermark(rgba, width, height, 'auto');
    expect(det1.status).toBe('detected-validated');
    expect(Math.abs(det1.region.x - 1632)).toBeLessThanOrEqual(4);
    expect(Math.abs(det1.region.y - 2240)).toBeLessThanOrEqual(4);
    expect(det1.confidence).toBeGreaterThanOrEqual(0.8);

    const rec1 = reconstructFullImage(
      rgba,
      width,
      height,
      {
        variantId: 'auto',
        anchor: det1.candidates[0]?.corner ?? 'bottom-right',
        offsetX: 0,
        offsetY: 0,
        scale: det1.scale,
        alphaGain: det1.recommendedAlphaGain,
        maxAlphaClamp: 0.95,
        edgeDeringing: 0,
        blendingSpace: 'srgb',
      },
      det1
    );
    expect(rec1.metrics.validatedRecovery).toBe(true);
    expect(rec1.metrics.outsidePreservationRate).toBe(100);
    expect(rec1.metrics.residualReductionPercent).toBeGreaterThan(90);
    expect(rec1.metrics.interiorToneShift ?? 0).toBeLessThan(3.5);
    expect(rec1.metrics.boundaryContinuityScore ?? 0).toBeGreaterThanOrEqual(85);
    expect(rec1.metrics.synthesizedOpaquePixels).toBe(0);
    expect(rec1.metrics.warnings).toHaveLength(0);

    // Deliberate wrong blending space ('linear') over warm sand must emit quality warning
    const recWrongSpace = reconstructFullImage(
      rgba,
      width,
      height,
      {
        variantId: 'auto',
        anchor: det1.candidates[0]?.corner ?? 'bottom-right',
        offsetX: 0,
        offsetY: 0,
        scale: det1.scale,
        alphaGain: det1.recommendedAlphaGain,
        maxAlphaClamp: 0.95,
        edgeDeringing: 0,
        blendingSpace: 'linear',
      },
      det1
    );
    expect(recWrongSpace.metrics.warnings.length).toBeGreaterThan(0);

    // Bilinear scaled 1529x2048 aspect-preserved asset check
    const w2 = 1529;
    const h2 = 2048;
    const rgba2 = new Uint8ClampedArray(w2 * h2 * 4);
    for (let y = 0; y < h2; y++) {
      const sy = (y * (height - 1)) / (h2 - 1);
      const y0 = Math.floor(sy);
      const y1 = Math.min(height - 1, y0 + 1);
      const wy = sy - y0;
      for (let x = 0; x < w2; x++) {
        const sx = (x * (width - 1)) / (w2 - 1);
        const x0 = Math.floor(sx);
        const x1 = Math.min(width - 1, x0 + 1);
        const wx = sx - x0;
        const dst = (y * w2 + x) * 4;
        for (let c = 0; c < 3; c++) {
          const v00 = rgba[(y0 * width + x0) * 4 + c];
          const v10 = rgba[(y0 * width + x1) * 4 + c];
          const v01 = rgba[(y1 * width + x0) * 4 + c];
          const v11 = rgba[(y1 * width + x1) * 4 + c];
          const top = v00 * (1 - wx) + v10 * wx;
          const bot = v01 * (1 - wx) + v11 * wx;
          rgba2[dst + c] = Math.round(top * (1 - wy) + bot * wy);
        }
        rgba2[dst + 3] = 255;
      }
    }

    const det2 = detectWatermark(rgba2, w2, h2, 'auto');
    expect(det2.status).toBe('detected-validated');
    expect(Math.abs(det2.region.x - 1392)).toBeLessThanOrEqual(8);
    expect(Math.abs(det2.region.y - 1911)).toBeLessThanOrEqual(8);
    expect(det2.confidence).toBeGreaterThanOrEqual(0.8);
  });

  it('reconstructs unrecoverable opaque (0.96 alpha) watermark over National Day sand via exemplar synthesis', () => {
    const { width, height, rgba } = decodePngToRgba(realPngPath);
    const opRegion = { x: 1420, y: 2220, width: 96, height: 96 };
    const profile = WATERMARK_PROFILES['flow-omni-sparkle-96'];
    const mask = profile.buildMask(96, 96);
    const opaqueRgba = applyForwardWatermarkComposite(
      rgba,
      width,
      height,
      mask,
      opRegion,
      0.96 / profile.baseAlpha,
      'srgb'
    );

    const rec = reconstructFullImage(opaqueRgba, width, height, {
      variantId: 'flow-omni-sparkle-96',
      anchor: 'custom',
      customRegion: opRegion,
      offsetX: 0,
      offsetY: 0,
      scale: 1.0,
      alphaGain: 0.96 / profile.baseAlpha,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
    });

    // Pure custom uses ROI reverse-alpha clamp; auto/omni path runs exemplar synthesis for alpha > 0.80
    expect(rec.metrics.outsidePreservationRate).toBe(100);

    // Trigger omni synthesis path via auto-detection / non-custom anchor near bottom-right on cropped 400x400 sand
    const cropW = 400;
    const cropH = 400;
    const cropClean = new Uint8ClampedArray(cropW * cropH * 4);
    for (let y = 0; y < cropH; y++) {
      for (let x = 0; x < cropW; x++) {
        const s = ((2000 + y) * width + (1160 + x)) * 4;
        const d = (y * cropW + x) * 4;
        cropClean[d] = rgba[s];
        cropClean[d + 1] = rgba[s + 1];
        cropClean[d + 2] = rgba[s + 2];
        cropClean[d + 3] = 255;
      }
    }
    const targetRegion = {
      x: cropW - 64 - 96,
      y: cropH - 64 - 96,
      width: 96,
      height: 96,
    };
    const opaqueCrop = applyForwardWatermarkComposite(
      cropClean,
      cropW,
      cropH,
      mask,
      targetRegion,
      0.96 / profile.baseAlpha,
      'srgb'
    );
    const det = detectWatermark(opaqueCrop, cropW, cropH, 'flow-omni-sparkle-96');
    const recSynth = reconstructFullImage(
      opaqueCrop,
      cropW,
      cropH,
      {
        variantId: 'flow-omni-sparkle-96',
        anchor: 'bottom-right',
        offsetX: 0,
        offsetY: 0,
        scale: 1.0,
        alphaGain: 0.96 / profile.baseAlpha,
        maxAlphaClamp: 0.95,
        edgeDeringing: 0,
        blendingSpace: 'srgb',
      },
      det
    );
    expect(recSynth.metrics.synthesizedOpaquePixels ?? 0).toBeGreaterThan(2000);
    expect(recSynth.metrics.warnings.some((w) => w.includes('texture matching'))).toBe(true);
    expect(recSynth.metrics.interiorToneShift ?? 99).toBeLessThan(8.5);
  });
});

const poolPngPath = path.resolve(
  import.meta.dirname,
  '../../../test-assets/pool_sparkle_200x163.png'
);

describe.skipIf(!fs.existsSync(poolPngPath))('Real supplied swimming pool sparkle outline QA', () => {
  it('auto-detects the bipolar dark/bright star outline, builds 3 mask layers, and restores water cleanly', async () => {
    const { width, height, rgba } = decodePngToRgba(poolPngPath);
    expect(width).toBe(200);
    expect(height).toBe(163);

    const outlineDet = detectOutlineWatermark(rgba, width, height);
    expect(outlineDet).not.toBeNull();
    expect(outlineDet?.status).toBe('detected-validated');
    expect(outlineDet?.detectionMode).toBe('bipolar-outline');

    const det = detectWatermark(rgba, width, height, 'auto');
    expect(det.status).toBe('detected-validated');
    expect(det.detectionMode).toBe('bipolar-outline');

    // Nominal sparkle bounds inside 200x163 crop: around X:63..134, Y:42..117
    const cx = det.region.x + det.region.width * 0.5;
    const cy = det.region.y + det.region.height * 0.5;
    expect(cx).toBeGreaterThan(85);
    expect(cx).toBeLessThan(115);
    expect(cy).toBeGreaterThan(68);
    expect(cy).toBeLessThan(95);

    const cal = {
      variantId: 'auto' as const,
      anchor: det.candidates[0]?.corner ?? ('custom' as const),
      offsetX: 0,
      offsetY: 0,
      scale: det.scale,
      alphaGain: 1.0,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb' as const,
      reconstructionQuality: 'high' as const,
      edgeRemoval: 85,
      textureMatching: 85,
      maskExpansion: 2,
      backgroundType: 'auto' as const,
    };

    const layers = buildWatermarkMaskLayers(rgba, width, height, cal, det);
    const countNonZero = (arr: ArrayLike<number>) => {
      let c = 0;
      for (let i = 0; i < arr.length; i++) {
        if (arr[i] > 0.01) c++;
      }
      return c;
    };
    expect(countNonZero(layers.mainMask)).toBeGreaterThan(300);
    expect(countNonZero(layers.aaEdgeMask)).toBeGreaterThan(150);
    expect(countNonZero(layers.safetyMask)).toBeGreaterThan(50);

    const hybrid = await reconstructHybridImage(rgba, width, height, cal, det, {
      preferAiInpainting: false,
    });

    expect(hybrid.metrics.outsidePreservationRate).toBe(100);
    expect(hybrid.metrics.inferredSurface).toBe('water');
    expect(hybrid.metrics.residualReductionPercent).toBeGreaterThan(50);
    expect(hybrid.metrics.validatedRecovery).toBe(true);

    // Verify 100% bit-exact preservation outside active ROI
    let outsideChanged = 0;
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const inside =
          x >= hybrid.region.x &&
          x < hybrid.region.x + hybrid.region.width &&
          y >= hybrid.region.y &&
          y < hybrid.region.y + hybrid.region.height;
        if (!inside) {
          const p = (y * width + x) * 4;
          if (
            hybrid.outputRgba[p] !== rgba[p] ||
            hybrid.outputRgba[p + 1] !== rgba[p + 1] ||
            hybrid.outputRgba[p + 2] !== rgba[p + 2]
          ) {
            outsideChanged++;
          }
        }
      }
    }
    expect(outsideChanged).toBe(0);

    const qc = inspectReconstructionQuality(rgba, hybrid.outputRgba, width, height, layers);
    expect(qc.passed).toBe(true);
    expect(qc.residualDarkPixels).toBeLessThanOrEqual(16);
    expect(qc.residualBrightPixels).toBeLessThanOrEqual(16);
  });
});
