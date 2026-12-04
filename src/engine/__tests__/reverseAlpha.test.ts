import { describe, expect, it } from 'vitest';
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
import type { WatermarkCalibration } from '../types';
import { buildCleanedFilename } from '../../lib/utils';

function makeTexturedBackground(width: number, height: number, seed = 17): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const wave1 = Math.sin((x + seed) * 0.08) * 34;
      const wave2 = Math.cos((y - seed) * 0.07) * 28;
      const grad = (x / width) * 65 + (y / height) * 45;
      rgba[idx] = Math.max(12, Math.min(210, Math.round(45 + grad + wave1)));
      rgba[idx + 1] = Math.max(12, Math.min(210, Math.round(62 + grad * 0.8 + wave2)));
      rgba[idx + 2] = Math.max(12, Math.min(210, Math.round(92 + grad * 0.6 - wave1 * 0.4)));
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('Reverse-alpha watermark reconstruction engine', () => {
  it('accurately detects Flow Omni 48px sparkle and mathematically recovers underlying pixels', () => {
    const w = 640;
    const h = 480;
    const clean = makeTexturedBackground(w, h);
    const profile = WATERMARK_PROFILES['flow-omni-sparkle-48'];
    const mask = profile.buildMask(profile.defaultWidth, profile.defaultHeight);
    const region = computeCornerRegion(w, h, profile, 'bottom-right', 1.0);

    const watermarked = applyForwardWatermarkComposite(clean, w, h, mask, region, 1.0);
    const detection = detectWatermark(watermarked, w, h, 'auto');

    expect(detection.status).toBe('detected-validated');
    expect(detection.selectedVariant).toBe('flow-omni-sparkle-48');
    expect(Math.abs(detection.region.x - region.x)).toBeLessThanOrEqual(2);
    expect(Math.abs(detection.region.y - region.y)).toBeLessThanOrEqual(2);
    expect(detection.confidence).toBeGreaterThanOrEqual(0.56);

    const calibration: WatermarkCalibration = {
      variantId: 'auto',
      anchor: 'bottom-right',
      offsetX: 0,
      offsetY: 0,
      scale: detection.scale,
      alphaGain: detection.recommendedAlphaGain,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
    };

    const result = reconstructFullImage(watermarked, w, h, calibration, detection);
    expect(result.metrics.validatedRecovery).toBe(true);
    expect(result.metrics.outsidePreservationRate).toBe(100);

    // Verify 100% bit-exact preservation outside active mask pixels
    let outsideMismatches = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const insideBox =
          x >= result.region.x &&
          x < result.region.x + result.region.width &&
          y >= result.region.y &&
          y < result.region.y + result.region.height;
        const pIdx = (y * w + x) * 4;
        if (!insideBox) {
          if (
            result.outputRgba[pIdx] !== watermarked[pIdx] ||
            result.outputRgba[pIdx + 1] !== watermarked[pIdx + 1] ||
            result.outputRgba[pIdx + 2] !== watermarked[pIdx + 2] ||
            result.outputRgba[pIdx + 3] !== watermarked[pIdx + 3]
          ) {
            outsideMismatches++;
          }
        }
      }
    }
    expect(outsideMismatches).toBe(0);

    // Verify high recovery accuracy inside ROI compared to true original clean pixels
    let totalAbsErr = 0;
    let count = 0;
    for (let my = 0; my < region.height; my++) {
      for (let mx = 0; mx < region.width; mx++) {
        const pIdx = ((region.y + my) * w + (region.x + mx)) * 4;
        totalAbsErr +=
          Math.abs(result.outputRgba[pIdx] - clean[pIdx]) +
          Math.abs(result.outputRgba[pIdx + 1] - clean[pIdx + 1]) +
          Math.abs(result.outputRgba[pIdx + 2] - clean[pIdx + 2]);
        count += 3;
      }
    }
    const mae = totalAbsErr / count;
    expect(mae).toBeLessThan(2.5);
  });

  it('detects Flow Omni 96px hi-res sparkle on >1024px frames', () => {
    const w = 1408;
    const h = 1152;
    const clean = makeTexturedBackground(w, h, 42);
    const profile = WATERMARK_PROFILES['flow-omni-sparkle-96'];
    const mask = profile.buildMask(profile.defaultWidth, profile.defaultHeight);
    const region = computeCornerRegion(w, h, profile, 'bottom-right', 1.0);

    const watermarked = applyForwardWatermarkComposite(clean, w, h, mask, region, 1.0);
    const detection = detectWatermark(watermarked, w, h, 'auto');

    expect(detection.status).toBe('detected-validated');
    expect(detection.selectedVariant).toBe('flow-omni-sparkle-96');
  });

  it('detects Google Flow / Veo wordmark across sampled multi-frame video buffer', () => {
    const w = 720;
    const h = 480;
    const profile = WATERMARK_PROFILES['flow-veo-wordmark'];
    const mask = profile.buildMask(profile.defaultWidth, profile.defaultHeight);
    const region = computeCornerRegion(w, h, profile, 'bottom-right', 1.0);

    const frames = [10, 35, 70, 110, 150].map((seed) => {
      const bg = makeTexturedBackground(w, h, seed);
      return {
        rgba: applyForwardWatermarkComposite(bg, w, h, mask, region, 1.0),
        width: w,
        height: h,
      };
    });

    const detection = detectWatermarkAcrossFrames(frames, 'auto');
    expect(detection.status).toBe('detected-validated');
    expect(detection.selectedVariant).toBe('flow-veo-wordmark');
  });

  it('rejects clean unwatermarked images without destructive blind subtraction', () => {
    const w = 640;
    const h = 480;
    const clean = makeTexturedBackground(w, h, 99);
    const detection = detectWatermark(clean, w, h, 'auto');

    expect(detection.status).toBe('unsupported-or-not-found');
    expect(detection.confidence).toBeLessThan(0.56);
  });

  it('preserves PNG iCCP and pHYs color metadata chunks with valid CRC', async () => {
    // Minimal synthetic PNG containing IHDR + iCCP + pHYs + IDAT + IEND
    const buildChunk = (type: string, data: Uint8Array) => {
      const out = new Uint8Array(12 + data.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, data.length, false);
      for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
      out.set(data, 8);
      return out;
    };
    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = buildChunk('IHDR', new Uint8Array(13));
    const iccpPayload = new Uint8Array([68, 105, 115, 112, 108, 97, 121, 0, 0, 120, 156, 3, 0]);
    const iccp = buildChunk('iCCP', iccpPayload);
    const phys = buildChunk('pHYs', new Uint8Array([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));
    const idat = buildChunk('IDAT', new Uint8Array([1, 2, 3]));
    const iend = buildChunk('IEND', new Uint8Array(0));

    const srcPng = new Uint8Array(
      sig.length + ihdr.length + iccp.length + phys.length + idat.length + iend.length
    );
    let offset = 0;
    for (const part of [sig, ihdr, iccp, phys, idat, iend]) {
      srcPng.set(part, offset);
      offset += part.length;
    }

    const extracted = extractColorMetadata(srcPng, 'image/png');
    expect(extracted.report.iccProfilePresent).toBe(true);
    expect(extracted.report.iccProfileName).toBe('Display');
    expect(extracted.report.dpiX).toBe(72);

    // Target PNG without metadata
    const plainPng = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
    offset = 0;
    for (const part of [sig, ihdr, idat, iend]) {
      plainPng.set(part, offset);
      offset += part.length;
    }

    const merged = await injectPngColorMetadata(plainPng, extracted);
    const reExtracted = extractColorMetadata(merged, 'image/png');
    expect(reExtracted.report.iccProfilePresent).toBe(true);
    expect(reExtracted.report.iccProfileName).toBe('Display');
    expect(reExtracted.report.dpiX).toBe(72);
  });

  it('recovers Omni Flash compact watermark with shadow compensation and linear-light mode', () => {
    const w = 640;
    const h = 360;
    const clean = makeTexturedBackground(w, h, 31);
    const profile = WATERMARK_PROFILES['flow-omni-flash-compact'];
    const mask = profile.buildMask(profile.defaultWidth, profile.defaultHeight);
    const region = computeCornerRegion(w, h, profile, 'bottom-right', 1.0);

    const watermarked = applyForwardWatermarkComposite(clean, w, h, mask, region, 1.0, 'linear');
    const detection = detectWatermark(watermarked, w, h, 'flow-omni-flash-compact');
    expect(detection.status).toBe('detected-validated');

    const calibration: WatermarkCalibration = {
      variantId: 'flow-omni-flash-compact',
      anchor: 'bottom-right',
      offsetX: 0,
      offsetY: 0,
      scale: 1.0,
      alphaGain: 1.0,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'linear',
    };
    const result = reconstructFullImage(watermarked, w, h, calibration, detection);
    expect(result.metrics.validatedRecovery).toBe(true);

    let errSum = 0;
    let count = 0;
    for (let my = 0; my < region.height; my++) {
      for (let mx = 0; mx < region.width; mx++) {
        const pIdx = ((region.y + my) * w + (region.x + mx)) * 4;
        errSum +=
          Math.abs(result.outputRgba[pIdx] - clean[pIdx]) +
          Math.abs(result.outputRgba[pIdx + 1] - clean[pIdx + 1]) +
          Math.abs(result.outputRgba[pIdx + 2] - clean[pIdx + 2]);
        count += 3;
      }
    }
    expect(errSum / count).toBeLessThan(2.5);
  });

  it('formats cleaned output filenames cleanly without double suffixing', () => {
    expect(buildCleanedFilename('flow_shot.jpg', 'png')).toBe('flow_shot_cleaned.png');
    expect(buildCleanedFilename('flow_shot_cleaned.png', 'png')).toBe('flow_shot_cleaned.png');
    expect(buildCleanedFilename('omni_clip.mov', 'mp4')).toBe('omni_clip_cleaned.mp4');
  });
});
