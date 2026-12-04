import { describe, expect, it } from 'vitest';
import {
  buildWatermarkMaskLayers,
} from '../maskDetector';
import {
  classifySurroundingBackground,
  harmonizeInpaintedRegion,
} from '../harmonizer';
import {
  buildSparkleCurveTable,
  sparkleSignedDistanceWithTable,
} from '../profiles';
import { detectWatermark, reconstructFullImage } from '../reverseAlpha';
import {
  createVideoTemporalProcessor,
  estimateMaskedOpticalFlow,
} from '../videoTemporal';
import type { ManualBrushMaskData, WatermarkCalibration } from '../types';

function makeWaterRipplePatch(w: number, h: number, shiftX = 0, shiftY = 0): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = x - shiftX;
      const sy = y - shiftY;
      const ripple = Math.sin(sx * 0.25 + sy * 0.1) * 14 + Math.cos(sx * 0.12 - sy * 0.28) * 10;
      const p = (y * w + x) * 4;
      out[p] = Math.max(0, Math.min(255, Math.round(42 + ripple * 0.5)));
      out[p + 1] = Math.max(0, Math.min(255, Math.round(145 + ripple * 0.8)));
      out[p + 2] = Math.max(0, Math.min(255, Math.round(178 + ripple * 0.7)));
      out[p + 3] = 255;
    }
  }
  return out;
}

function stampBipolarOutline(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  radius: number
): void {
  const r = radius;
  const tbl = buildSparkleCurveTable(r, r, 0.225, 0.045);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sd = sparkleSignedDistanceWithTable(x + 0.5, y + 0.5, cx, cy, tbl);
      if (Math.abs(sd) > 2.2) continue;
      const p = (y * w + x) * 4;
      const delta = sd <= 0 ? -48 : 42;
      const wRing = Math.max(0, 1 - Math.abs(Math.abs(sd) - 0.8) / 1.4);
      rgba[p] = Math.max(0, Math.min(255, Math.round(rgba[p] + delta * wRing)));
      rgba[p + 1] = Math.max(0, Math.min(255, Math.round(rgba[p + 1] + delta * wRing)));
      rgba[p + 2] = Math.max(0, Math.min(255, Math.round(rgba[p + 2] + delta * wRing)));
    }
  }
}

describe('V2 Hybrid Engine: 3-Layer Masking, Manual Brush, Harmonizer & Temporal Optical Flow', () => {
  it('expands safety mask via maskExpansion and honors Manual Mask Brush add/erase strokes', () => {
    const w = 180;
    const h = 180;
    const rgba = makeWaterRipplePatch(w, h);
    stampBipolarOutline(rgba, w, h, 90, 90, 32);

    const det = detectWatermark(rgba, w, h, 'auto');
    expect(det.status).toBe('detected-validated');

    const cal0: WatermarkCalibration = {
      variantId: 'auto',
      anchor: 'custom',
      customRegion: det.region,
      offsetX: 0,
      offsetY: 0,
      scale: det.scale,
      alphaGain: 1,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
      maskExpansion: 0,
    };
    const cal4: WatermarkCalibration = { ...cal0, maskExpansion: 4 };

    const layers0 = buildWatermarkMaskLayers(rgba, w, h, cal0, det);
    const layers4 = buildWatermarkMaskLayers(rgba, w, h, cal4, det);
    const countOnes = (arr: Uint8Array) => arr.reduce((a, v) => a + (v ? 1 : 0), 0);
    expect(countOnes(layers4.combinedBinary)).toBeGreaterThan(countOnes(layers0.combinedBinary));

    // Paint an explicit add patch far left (18..28, 18..28) and erase patch on right tip of star
    const addMask = new Uint8Array(w * h);
    const eraseMask = new Uint8Array(w * h);
    for (let y = 18; y < 28; y++) {
      for (let x = 18; x < 28; x++) {
        addMask[y * w + x] = 1;
        rgba[(y * w + x) * 4] = 255;
        rgba[(y * w + x) * 4 + 1] = 20;
        rgba[(y * w + x) * 4 + 2] = 20;
      }
    }
    const eraseX = Math.round(det.region.x + det.region.width - 4);
    const eraseY = Math.round(det.region.y + det.region.height * 0.5);
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        eraseMask[(eraseY + dy) * w + (eraseX + dx)] = 1;
      }
    }

    const manualBrushMask: ManualBrushMaskData = { width: w, height: h, addMask, eraseMask };
    const recBrush = reconstructFullImage(rgba, w, h, { ...cal0, manualBrushMask }, det);

    // Manually painted red spot at (23,23) must be cleanly inpainted toward surrounding turquoise water
    const pBrush = (23 * w + 23) * 4;
    expect(recBrush.outputRgba[pBrush + 1]).toBeGreaterThan(100);
    expect(recBrush.outputRgba[pBrush]).toBeLessThan(120);

    // Erased pixel must remain 100% untouched bit-for-bit
    const pErase = (eraseY * w + eraseX) * 4;
    expect(recBrush.outputRgba[pErase]).toBe(rgba[pErase]);
    expect(recBrush.outputRgba[pErase + 1]).toBe(rgba[pErase + 1]);
    expect(recBrush.outputRgba[pErase + 2]).toBe(rgba[pErase + 2]);
  });

  it('classifies water vs smooth sky gradients and harmonizes tone drift seamlessly', () => {
    const w = 140;
    const h = 140;
    const region = { x: 38, y: 38, width: 64, height: 64 };

    const water = makeWaterRipplePatch(w, h);
    expect(classifySurroundingBackground(water, w, h, region)).toBe('water');

    const sky = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = (y * w + x) * 4;
        sky[p] = 85;
        sky[p + 1] = Math.round(145 + (y / h) * 40);
        sky[p + 2] = 225;
        sky[p + 3] = 255;
      }
    }
    expect(classifySurroundingBackground(sky, w, h, region)).toBe('sky');

    // Create deliberate +38 brightness offset candidate patch inside central 24x24 mask
    const mask = new Uint8Array(w * h);
    const badCand = new Uint8ClampedArray(sky);
    for (let y = 58; y < 82; y++) {
      for (let x = 58; x < 82; x++) {
        const idx = y * w + x;
        mask[idx] = 1;
        const p = idx * 4;
        badCand[p] = Math.min(255, sky[p] + 38);
        badCand[p + 1] = Math.min(255, sky[p + 1] + 38);
        badCand[p + 2] = Math.min(255, sky[p + 2] + 38);
      }
    }
    const harm = harmonizeInpaintedRegion(sky, badCand, w, h, region, mask, 'sky', 95);
    const innerP = (70 * w + 70) * 4;
    expect(Math.abs(harm[innerP] - sky[innerP])).toBeLessThan(8);
  });

  it('tracks Lucas-Kanade optical flow across moving frames and rejects scene cuts without ghosting', async () => {
    const w = 160;
    const h = 160;
    const frame0 = makeWaterRipplePatch(w, h, 0, 0);
    const frame1 = makeWaterRipplePatch(w, h, 3, -2);
    const frame2 = makeWaterRipplePatch(w, h, 6, -4);

    // Frame 3: abrupt scene cut to a dark warm terracotta wall (no turquoise!)
    const frame3Cut = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < w * h; i++) {
      const p = i * 4;
      frame3Cut[p] = 152;
      frame3Cut[p + 1] = 74;
      frame3Cut[p + 2] = 52;
      frame3Cut[p + 3] = 255;
    }

    for (const fr of [frame0, frame1, frame2, frame3Cut]) {
      stampBipolarOutline(fr, w, h, 80, 80, 30);
    }

    const luma = (rgba: Uint8ClampedArray) => {
      const out = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) {
        out[i] = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
      }
      return out;
    };

    const det0 = detectWatermark(frame0, w, h, 'auto');
    expect(det0.status).toBe('detected-validated');
    const layers = buildWatermarkMaskLayers(frame0, w, h, {
      variantId: 'auto',
      anchor: 'custom',
      customRegion: det0.region,
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      alphaGain: 1,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
    }, det0);

    const flow01 = estimateMaskedOpticalFlow(
      luma(frame0),
      luma(frame1),
      frame0,
      frame1,
      layers.combinedBinary,
      w,
      h
    );
    expect(flow01.sceneCut).toBe(false);
    expect(Math.abs(flow01.dx - 3)).toBeLessThan(0.6);
    expect(Math.abs(flow01.dy + 2)).toBeLessThan(0.6);
    expect(flow01.flowConfidence).toBeGreaterThan(0.7);

    const flow23 = estimateMaskedOpticalFlow(
      luma(frame2),
      luma(frame3Cut),
      frame2,
      frame3Cut,
      layers.combinedBinary,
      w,
      h
    );
    expect(flow23.sceneCut).toBe(true);
    expect(flow23.flowConfidence).toBe(0);

    const proc = createVideoTemporalProcessor({
      mediaWidth: w,
      mediaHeight: h,
      calibration: {
        variantId: 'auto',
        anchor: 'custom',
        customRegion: det0.region,
        offsetX: 0,
        offsetY: 0,
        scale: det0.scale,
        alphaGain: 1,
        maxAlphaClamp: 0.95,
        edgeDeringing: 0,
        blendingSpace: 'srgb',
        reconstructionQuality: 'standard',
        edgeRemoval: 85,
        textureMatching: 85,
        maskExpansion: 2,
      },
      detection: det0,
    });

    const frames = [frame0, frame1, frame2, frame3Cut].map((f) => new Uint8ClampedArray(f));
    let lastOut = null;
    for (let i = 0; i < frames.length; i++) {
      const buf = frames[i];
      lastOut = await proc.processFrame({
        frameIndex: i,
        readCropRgba: (cx, cy, cw, ch) => {
          const out = new Uint8ClampedArray(cw * ch * 4);
          for (let y = 0; y < ch; y++) {
            const s = ((cy + y) * w + cx) * 4;
            out.set(buf.subarray(s, s + cw * 4), y * cw * 4);
          }
          return out;
        },
        writeCropRgba: (cx, cy, cw, ch, rgbaIn) => {
          for (let y = 0; y < ch; y++) {
            const d = ((cy + y) * w + cx) * 4;
            buf.set(rgbaIn.subarray(y * cw * 4, (y + 1) * cw * 4), d);
          }
        },
      });
    }

    expect(lastOut?.sceneCut).toBe(true);
    // Center of cut frame (80,80) must be warm terracotta (R >> B), ZERO turquoise ghosting!
    const cutCenter = (80 * w + 80) * 4;
    expect(frames[3][cutCenter]).toBeGreaterThan(120);
    expect(frames[3][cutCenter + 2]).toBeLessThan(85);
  });

  it('commits translucent-alpha Method A removal in createVideoTemporalProcessor even when combinedBinary is empty', async () => {
    const w = 192;
    const h = 192;
    const { WATERMARK_PROFILES } = await import('../profiles');
    const profile = WATERMARK_PROFILES['flow-omni-sparkle-48'];
    const mask = profile.buildMask(48, 48);

    const makeBg = (shiftX: number) => {
      const buf = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const i = (y * w + x) * 4;
          buf[i] = 48 + Math.round(14 * Math.sin((x - shiftX) * 0.14));
          buf[i + 1] = 86 + Math.round(16 * Math.cos(y * 0.12));
          buf[i + 2] = 62;
          buf[i + 3] = 255;
        }
      }
      return buf;
    };

    const clean0 = makeBg(0);
    const clean1 = makeBg(3);
    const rx = w - 48 - 32;
    const ry = h - 48 - 32;
    const alphaGain = 0.72;
    const composite = (bg: Uint8ClampedArray) => {
      const out = new Uint8ClampedArray(bg);
      for (let my = 0; my < 48; my++) {
        for (let mx = 0; mx < 48; mx++) {
          const a = Math.min(0.95, mask.alpha[my * 48 + mx] * alphaGain);
          if (a <= 0.002) continue;
          const p = ((ry + my) * w + (rx + mx)) * 4;
          out[p] = Math.round(bg[p] * (1 - a) + mask.logoR[my * 48 + mx] * a);
          out[p + 1] = Math.round(bg[p + 1] * (1 - a) + mask.logoG[my * 48 + mx] * a);
          out[p + 2] = Math.round(bg[p + 2] * (1 - a) + mask.logoB[my * 48 + mx] * a);
        }
      }
      return out;
    };

    const wm0 = composite(clean0);
    const wm1 = composite(clean1);
    const det = detectWatermark(wm0, w, h, 'flow-omni-sparkle-48');
    expect(det.status).toBe('detected-validated');
    expect(det.detectionMode).toBe('translucent-alpha');

    const cal: WatermarkCalibration = {
      variantId: 'flow-omni-sparkle-48',
      anchor: 'bottom-right',
      offsetX: 0,
      offsetY: 0,
      scale: 1,
      alphaGain,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
      reconstructionQuality: 'high',
    };

    const proc = createVideoTemporalProcessor({
      mediaWidth: w,
      mediaHeight: h,
      calibration: cal,
      detection: det,
    });

    const frames = [new Uint8ClampedArray(wm0), new Uint8ClampedArray(wm1)];
    for (let i = 0; i < frames.length; i++) {
      const buf = frames[i];
      await proc.processFrame({
        frameIndex: i,
        readCropRgba: (cx, cy, cw, ch) => {
          const out = new Uint8ClampedArray(cw * ch * 4);
          for (let y = 0; y < ch; y++) {
            const s = ((cy + y) * w + cx) * 4;
            out.set(buf.subarray(s, s + cw * 4), y * cw * 4);
          }
          return out;
        },
        writeCropRgba: (cx, cy, cw, ch, rgbaIn) => {
          for (let y = 0; y < ch; y++) {
            const d = ((cy + y) * w + cx) * 4;
            buf.set(rgbaIn.subarray(y * cw * 4, (y + 1) * cw * 4), d);
          }
        },
      });
    }

    // Center pixel inside sparkle (rx+24, ry+24) must recover clean background (not remain bright white)
    const cp = ((ry + 24) * w + (rx + 24)) * 4;
    expect(Math.abs(frames[0][cp] - clean0[cp])).toBeLessThan(8);
    expect(Math.abs(frames[0][cp + 1] - clean0[cp + 1])).toBeLessThan(8);
    expect(Math.abs(frames[1][cp] - clean1[cp])).toBeLessThan(8);
    expect(Math.abs(frames[1][cp + 1] - clean1[cp + 1])).toBeLessThan(8);
  });
});
