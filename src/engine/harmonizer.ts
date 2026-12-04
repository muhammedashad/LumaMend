import type {
  BackgroundSurfaceType,
  QualityControlReport,
  WatermarkMaskLayers,
  WatermarkRegion,
} from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clampFloat(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lum(r: number, g: number, b: number): number {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * Classifies the clean surrounding background around a watermark ROI so Method C
 * chooses surface-appropriate texture synthesis & gradient harmonization rules.
 */
export function classifySurroundingBackground(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  region: WatermarkRegion,
  combinedBinary?: Uint8Array
): Exclude<BackgroundSurfaceType, 'auto'> {
  let sumR = 0,
    sumG = 0,
    sumB = 0,
    cnt = 0;
  let gradHoriz = 0,
    gradVert = 0,
    sharpEdges = 0,
    lapSum = 0;

  const pad = 16;
  const x0 = Math.max(1, region.x - pad);
  const y0 = Math.max(1, region.y - pad);
  const x1 = Math.min(width - 2, region.x + region.width + pad);
  const y1 = Math.min(height - 2, region.y + region.height + pad);

  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const lx = x - region.x;
      const ly = y - region.y;
      if (
        combinedBinary &&
        lx >= 0 &&
        ly >= 0 &&
        lx < region.width &&
        ly < region.height &&
        combinedBinary[ly * region.width + lx]
      ) {
        continue;
      }
      if (!combinedBinary && lx >= 0 && ly >= 0 && lx < region.width && ly < region.height) {
        continue;
      }
      const p = (y * width + x) * 4;
      const lC = lum(rgba[p], rgba[p + 1], rgba[p + 2]);
      const lR = lum(rgba[p + 4], rgba[p + 5], rgba[p + 6]);
      const lD = lum(rgba[p + width * 4], rgba[p + width * 4 + 1], rgba[p + width * 4 + 2]);
      const gx = Math.abs(lR - lC);
      const gy = Math.abs(lD - lC);

      sumR += rgba[p];
      sumG += rgba[p + 1];
      sumB += rgba[p + 2];
      gradHoriz += gx;
      gradVert += gy;
      const edgeMag = Math.hypot(gx, gy);
      if (edgeMag > 16) sharpEdges++;
      lapSum += edgeMag;
      cnt++;
    }
  }

  if (cnt === 0) return 'general';
  const mR = sumR / cnt;
  const mG = sumG / cnt;
  const mB = sumB / cnt;
  const meanEdge = lapSum / cnt;
  const sharpRatio = sharpEdges / cnt;
  const anisotropy = gradVert > 1e-3 ? Math.max(gradHoriz, gradVert) / Math.min(gradHoriz + 1e-3, gradVert + 1e-3) : 1;

  // Sky: bright cool/blue gradient, very smooth variation & almost no sharp ripples/edges
  if (lum(mR, mG, mB) > 145 && meanEdge < 2.2 && sharpRatio < 0.01 && mB > mG * 1.02) {
    return 'sky';
  }
  // Water: turquoise/cyan/aqua/blue-green dominant OR textured ripples
  if ((mG > mR * 1.04 && mB >= mR * 0.92 && meanEdge < 12) || (mB > mR * 1.12 && anisotropy > 1.2)) {
    return 'water';
  }
  // Sand: warm earthy tan/ochre (R > G > B) with moderate isotropic granular texture
  if (mR > mG * 1.12 && mG > mB * 1.15 && sharpRatio < 0.14) {
    return 'sand';
  }
  // Architecture: strong straight edges or high contrast structural transitions
  if (sharpRatio >= 0.08 || meanEdge >= 10) {
    return 'architecture';
  }
  return 'general';
}

/**
 * Method C — Texture and Color Harmonization (Zero-Blur).
 * Fixes seam color/brightness drift via harmonic Poisson border offset transfer and
 * restores authentic local micro-grain/ripple detail on neural or exemplar-synthesized fills.
 */
export function harmonizeInpaintedRegion(
  originalRgba: Uint8ClampedArray,
  candidateRgba: Uint8ClampedArray,
  width: number,
  _height: number,
  region: WatermarkRegion,
  combinedBinary: Uint8Array,
  surface: Exclude<BackgroundSurfaceType, 'auto'>,
  textureMatchingPct = 80,
  isNeuralInpaint = false
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(originalRgba);
  const ww = region.width;
  const wh = region.height;
  const strength = clampFloat(textureMatchingPct / 100, 0, 1);

  // Copy working patch channels cleanly
  const buf = new Float32Array(ww * wh * 3);
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const gx = region.x + x;
      const gy = region.y + y;
      const idx = y * ww + x;
      const s = (gy * width + gx) * 4;
      const b = idx * 3;
      const src = combinedBinary[idx] ? candidateRgba : originalRgba;
      buf[b] = src[s];
      buf[b + 1] = src[s + 1];
      buf[b + 2] = src[s + 2];
    }
  }

  // 1. Harmonic boundary offset transfer (∇²Δ = 0) aligns boundary color, brightness, & gradient seamlessly
  // Compute 1px outer-to-inner seam difference at border pixels touching known exterior
  const offsetField = new Float32Array(ww * wh * 3);
  const borderFixed = new Uint8Array(ww * wh);
  for (let y = 1; y < wh - 1; y++) {
    for (let x = 1; x < ww - 1; x++) {
      const idx = y * ww + x;
      if (!combinedBinary[idx]) continue;
      const touchesClean =
        !combinedBinary[idx - 1] ||
        !combinedBinary[idx + 1] ||
        !combinedBinary[idx - ww] ||
        !combinedBinary[idx + ww];
      if (!touchesClean) continue;

      let extR = 0,
        extG = 0,
        extB = 0,
        extCnt = 0;
      for (const [dx, dy] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const ni = (y + dy) * ww + (x + dx);
        if (!combinedBinary[ni]) {
          extR += buf[ni * 3];
          extG += buf[ni * 3 + 1];
          extB += buf[ni * 3 + 2];
          extCnt++;
        }
      }
      if (extCnt > 0) {
        const b = idx * 3;
        offsetField[b] = clampFloat(extR / extCnt - buf[b], -22, 22);
        offsetField[b + 1] = clampFloat(extG / extCnt - buf[b + 1], -22, 22);
        offsetField[b + 2] = clampFloat(extB / extCnt - buf[b + 2], -22, 22);
        borderFixed[idx] = 1;
      }
    }
  }

  for (let iter = 0; iter < 18; iter++) {
    for (let y = 1; y < wh - 1; y++) {
      for (let x = 1; x < ww - 1; x++) {
        const idx = y * ww + x;
        if (!combinedBinary[idx] || borderFixed[idx]) continue;
        const b = idx * 3;
        for (let c = 0; c < 3; c++) {
          offsetField[b + c] =
            0.25 *
            (offsetField[b - 3 + c] +
              offsetField[b + 3 + c] +
              offsetField[b - ww * 3 + c] +
              offsetField[b + ww * 3 + c]);
        }
      }
    }
  }

  const rawOffsetWeight =
    strength * (surface === 'sky' ? 0.72 : surface === 'architecture' ? 0.45 : 0.62);
  const offsetWeight = isNeuralInpaint ? rawOffsetWeight * 0.22 : rawOffsetWeight;
  for (let i = 0; i < ww * wh; i++) {
    if (!combinedBinary[i]) continue;
    const b = i * 3;
    const offR = isNeuralInpaint ? clampFloat(offsetField[b], -10, 10) : offsetField[b];
    const offG = isNeuralInpaint ? clampFloat(offsetField[b + 1], -10, 10) : offsetField[b + 1];
    const offB = isNeuralInpaint ? clampFloat(offsetField[b + 2], -10, 10) : offsetField[b + 2];
    buf[b] = clampFloat(buf[b] + offR * offsetWeight, 0, 255);
    buf[b + 1] = clampFloat(buf[b + 1] + offG * offsetWeight, 0, 255);
    buf[b + 2] = clampFloat(buf[b + 2] + offB * offsetWeight, 0, 255);
  }

  // 2. Natural grain / high-frequency detail transfer for quantized neural water/sand surfaces
  if (strength > 0.15 && (surface === 'water' || surface === 'sand' || surface === 'general')) {
    let extLapSq = 0,
      extCnt = 0;
    let inLapSq = 0,
      inCnt = 0;
    const cleanHighPass: Array<{ dr: number; dg: number; db: number }> = [];

    for (let y = 2; y < wh - 2; y++) {
      for (let x = 2; x < ww - 2; x++) {
        const idx = y * ww + x;
        const b = idx * 3;
        const meanR =
          0.25 * (buf[b - 3] + buf[b + 3] + buf[b - ww * 3] + buf[b + ww * 3]);
        const meanG =
          0.25 * (buf[b - 2] + buf[b + 4] + buf[b - ww * 3 + 1] + buf[b + ww * 3 + 1]);
        const meanB =
          0.25 * (buf[b - 1] + buf[b + 5] + buf[b - ww * 3 + 2] + buf[b + ww * 3 + 2]);
        const dr = buf[b] - meanR;
        const dg = buf[b + 1] - meanG;
        const db = buf[b + 2] - meanB;
        const hpSq = dr * dr + dg * dg + db * db;

        if (!combinedBinary[idx]) {
          extLapSq += hpSq;
          extCnt++;
          if (hpSq < 48) {
            cleanHighPass.push({ dr, dg, db });
          }
        } else {
          inLapSq += hpSq;
          inCnt++;
        }
      }
    }

    const extStd = extCnt > 0 ? Math.sqrt(extLapSq / extCnt) : 0;
    const inStd = inCnt > 0 ? Math.sqrt(inLapSq / inCnt) : 0;

    // Transfer subtle authentic grain ONLY when neural fill is cleaner/flatter than natural exterior grain
    if (extStd > inStd * 1.35 && cleanHighPass.length > 24) {
      const deficitRatio = clampFloat((extStd - inStd) / Math.max(1, extStd), 0, 0.75) * strength;
      let rng = (region.x * 73856093) ^ (region.y * 19349663) ^ 0x9e3779b9;
      for (let y = 0; y < wh; y++) {
        for (let x = 0; x < ww; x++) {
          const idx = y * ww + x;
          if (!combinedBinary[idx]) continue;
          rng = (Math.imul(rng, 1664525) + 1013904223) | 0;
          const sample = cleanHighPass[Math.abs(rng) % cleanHighPass.length];
          const b = idx * 3;
          // Preserve water/sand hue balance using mostly luminance-matched grain sample
          const lumNoise = lum(sample.dr, sample.dg, sample.db) * deficitRatio;
          buf[b] = clampFloat(buf[b] + lumNoise * 0.75 + sample.dr * deficitRatio * 0.25, 0, 255);
          buf[b + 1] = clampFloat(buf[b + 1] + lumNoise * 0.75 + sample.dg * deficitRatio * 0.25, 0, 255);
          buf[b + 2] = clampFloat(buf[b + 2] + lumNoise * 0.75 + sample.db * deficitRatio * 0.25, 0, 255);
        }
      }
    }
  }

  // 3. Commit full harmonized/inpainted mask cleanly without leaking watermarked perimeter pixels back
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const idx = y * ww + x;
      if (!combinedBinary[idx]) continue;

      const gx = region.x + x;
      const gy = region.y + y;
      const outIdx = (gy * width + gx) * 4;
      const b = idx * 3;

      out[outIdx] = clampByte(buf[b]);
      out[outIdx + 1] = clampByte(buf[b + 1]);
      out[outIdx + 2] = clampByte(buf[b + 2]);
    }
  }

  return out;
}

/**
 * Post-reconstruction Quality Control audit (Section 8) inspecting residual dark/bright strokes,
 * boundary halos, color/luminance differences, and texture discontinuities across modified masks.
 */
export function inspectReconstructionQuality(
  originalRgba: Uint8ClampedArray,
  reconstructedRgba: Uint8ClampedArray,
  width: number,
  height: number,
  layers: WatermarkMaskLayers
): QualityControlReport {
  const { region, combinedBinary, aaEdgeMask } = layers;
  const ww = region.width;
  const wh = region.height;

  // Estimate exterior clean color & noise baseline inside working box where combinedBinary === 0
  let bgR = 0,
    bgG = 0,
    bgB = 0,
    bgCnt = 0;
  let bgLapSq = 0;
  let inR = 0,
    inG = 0,
    inB = 0,
    inCnt = 0;
  let inLapSq = 0;

  let residualDarkPixels = 0;
  let residualBrightPixels = 0;
  let haloSum = 0;
  let haloCnt = 0;
  let edgeAnomalySum = 0;
  let edgeAnomalyCnt = 0;

  const getLum = (buf: Uint8ClampedArray, x: number, y: number) => {
    const cx = Math.max(0, Math.min(width - 1, x));
    const cy = Math.max(0, Math.min(height - 1, y));
    const p = (cy * width + cx) * 4;
    return lum(buf[p], buf[p + 1], buf[p + 2]);
  };

  for (let y = 2; y < wh - 2; y++) {
    for (let x = 2; x < ww - 2; x++) {
      const idx = y * ww + x;
      const gx = region.x + x;
      const gy = region.y + y;
      const p = (gy * width + gx) * 4;
      const lap =
        Math.abs(
          4 * getLum(reconstructedRgba, gx, gy) -
            getLum(reconstructedRgba, gx - 1, gy) -
            getLum(reconstructedRgba, gx + 1, gy) -
            getLum(reconstructedRgba, gx, gy - 1) -
            getLum(reconstructedRgba, gx, gy + 1)
        ) * 0.25;

      if (!combinedBinary[idx] && layers.mainMask[idx] <= 0.05) {
        bgR += reconstructedRgba[p];
        bgG += reconstructedRgba[p + 1];
        bgB += reconstructedRgba[p + 2];
        bgLapSq += lap * lap;
        bgCnt++;
      } else {
        inR += reconstructedRgba[p];
        inG += reconstructedRgba[p + 1];
        inB += reconstructedRgba[p + 2];
        inLapSq += lap * lap;
        inCnt++;
      }

      if (aaEdgeMask[idx] > 0.25 || combinedBinary[idx]) {
        // Local neighbor prediction from outer ring offset +-3px
        const nAvg =
          0.25 *
          (getLum(reconstructedRgba, gx - 3, gy) +
            getLum(reconstructedRgba, gx + 3, gy) +
            getLum(reconstructedRgba, gx, gy - 3) +
            getLum(reconstructedRgba, gx, gy + 3));
        const curL = lum(reconstructedRgba[p], reconstructedRgba[p + 1], reconstructedRgba[p + 2]);
        const origL = lum(originalRgba[p], originalRgba[p + 1], originalRgba[p + 2]);
        const diff = curL - nAvg;
        const origDiff = Math.abs(origL - nAvg);

        if (diff < -18 && Math.abs(diff) > origDiff * 0.65) {
          residualDarkPixels++;
        } else if (diff > 18 && diff > origDiff * 0.65) {
          residualBrightPixels++;
        }
        haloSum += lap;
        haloCnt++;
        edgeAnomalySum += Math.abs(diff);
        edgeAnomalyCnt++;
      }
    }
  }

  const mBgR = bgCnt > 0 ? bgR / bgCnt : 128;
  const mBgG = bgCnt > 0 ? bgG / bgCnt : 128;
  const mBgB = bgCnt > 0 ? bgB / bgCnt : 128;
  const mInR = inCnt > 0 ? inR / inCnt : mBgR;
  const mInG = inCnt > 0 ? inG / inCnt : mBgG;
  const mInB = inCnt > 0 ? inB / inCnt : mBgB;

  const luminanceDiff = Math.abs(lum(mInR, mInG, mInB) - lum(mBgR, mBgG, mBgB));
  const colorDiff =
    (Math.abs(mInR - mBgR) + Math.abs(mInG - mBgG) + Math.abs(mInB - mBgB)) / 3;
  const bgTex = bgCnt > 0 ? Math.sqrt(bgLapSq / bgCnt) : 1;
  const inTex = inCnt > 0 ? Math.sqrt(inLapSq / inCnt) : bgTex;
  const textureDiscontinuity = bgTex > 0.5 ? Math.abs(inTex / bgTex - 1) : 0;
  const haloScore = haloCnt > 0 ? haloSum / haloCnt : 0;
  const edgeAnomalyScore = edgeAnomalyCnt > 0 ? edgeAnomalySum / edgeAnomalyCnt : 0;

  const warnings: string[] = [];
  if (residualDarkPixels > Math.max(12, inCnt * 0.04)) {
    warnings.push(
      `Detected ${residualDarkPixels} residual dark edge pixels along watermark boundary — increase Mask Expansion or refine with Manual Mask Brush.`
    );
  }
  if (residualBrightPixels > Math.max(12, inCnt * 0.04)) {
    warnings.push(
      `Detected ${residualBrightPixels} residual bright halo pixels — increase Edge Removal or try High/Maximum Reconstruction Quality.`
    );
  }
  if (colorDiff > 10.5 && inCnt > 0 && bgCnt > 0) {
    warnings.push(
      `Color/luminance difference (${colorDiff.toFixed(1)} levels) remains across boundary — check Texture Matching or Background Surface type.`
    );
  }
  if (bgTex > 2.0 && textureDiscontinuity > 0.72) {
    warnings.push(
      'Texture variance discontinuity detected across reconstructed mask — consider increasing Texture Matching or switching quality tier.'
    );
  }

  return {
    residualDarkPixels,
    residualBrightPixels,
    edgeAnomalyScore: Number(edgeAnomalyScore.toFixed(2)),
    luminanceDiff: Number(luminanceDiff.toFixed(2)),
    colorDiff: Number(colorDiff.toFixed(2)),
    textureDiscontinuity: Number(textureDiscontinuity.toFixed(2)),
    haloScore: Number(haloScore.toFixed(2)),
    passed: warnings.length === 0,
    warnings,
  };
}
