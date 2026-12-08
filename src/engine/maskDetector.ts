import {
  WATERMARK_PROFILES,
  buildSparkleCurveTable,
  computeCornerRegion,
  computeGeminiSparkleSpec,
  sparkleSignedDistanceWithTable,
} from './profiles';
import type {
  ConcreteWatermarkVariantId,
  DetectionCandidate,
  WatermarkAnchorCorner,
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkMaskLayers,
  WatermarkRegion,
} from './types';

function clampFloat(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function buildLumaGrid(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const n = w * h;
  const luma = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    luma[i] = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
  }
  return luma;
}

function lumAt(rgba: Uint8ClampedArray, w: number, h: number, x: number, y: number): number {
  const cx = Math.max(0, Math.min(w - 1, Math.round(x)));
  const cy = Math.max(0, Math.min(h - 1, Math.round(y)));
  const i = (cy * w + cx) * 4;
  return 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
}

function lumBilinearGrid(luma: Float32Array, w: number, h: number, fx: number, fy: number): number {
  const x0 = Math.max(0, Math.min(w - 2, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(h - 2, Math.floor(fy)));
  const tx = fx - x0;
  const ty = fy - y0;
  const row0 = y0 * w + x0;
  const row1 = row0 + w;
  const l00 = luma[row0];
  const l10 = luma[row0 + 1];
  const l01 = luma[row1];
  const l11 = luma[row1 + 1];
  return (l00 * (1 - tx) + l10 * tx) * (1 - ty) + (l01 * (1 - tx) + l11 * tx) * ty;
}

interface ContourRay {
  dx: number;
  dy: number;
  ux: number;
  uy: number;
  q: number;
}

interface ContourRayTemplate {
  rx: number;
  ry: number;
  qScale: number;
  rpRatio: number;
  rays: ContourRay[];
  tips: Array<{ dx: number; dy: number; ux: number; uy: number }>;
}

function buildContourRayTemplate(
  rx: number,
  ry: number,
  qScale = 0.225,
  rpRatio = 0.045
): ContourRayTemplate {
  const tbl = buildSparkleCurveTable(rx, ry, qScale, rpRatio);
  const rays: ContourRay[] = [];
  for (let q = 0; q < 4; q++) {
    const sxSign = q === 0 || q === 3 ? 1 : -1;
    const sySign = q < 2 ? -1 : 1;
    for (let i = 1; i <= 10; i++) {
      const idxT = Math.round((i / 11) * tbl.steps);
      const px = sxSign * tbl.xs[idxT];
      const py = sySign * tbl.ys[idxT];
      const gx =
        sparkleSignedDistanceWithTable(px + 0.4, py, 0, 0, tbl) -
        sparkleSignedDistanceWithTable(px - 0.4, py, 0, 0, tbl);
      const gy =
        sparkleSignedDistanceWithTable(px, py + 0.4, 0, 0, tbl) -
        sparkleSignedDistanceWithTable(px, py - 0.4, 0, 0, tbl);
      const len = Math.hypot(gx, gy) || 1;
      const ux = gx / len;
      const uy = gy / len;
      rays.push({
        dx: px + ux * tbl.rp,
        dy: py + uy * tbl.rp,
        ux,
        uy,
        q,
      });
    }
  }
  const tips = [
    { dx: 0, dy: -(ry - tbl.rp) - tbl.rp, ux: 0, uy: -1 },
    { dx: 0, dy: ry - tbl.rp + tbl.rp, ux: 0, uy: 1 },
    { dx: -(rx - tbl.rp) - tbl.rp, dy: 0, ux: -1, uy: 0 },
    { dx: rx - tbl.rp + tbl.rp, dy: 0, ux: 1, uy: 0 },
  ];
  return { rx, ry, qScale, rpRatio, rays, tips };
}

interface OutlineScoreResult {
  score: number;
  fitScore: number;
  minQuadHit: number;
  bipolarEnergy: number;
  contourHitFrac: number;
  qScale: number;
  rpRatio: number;
}

/**
 * Evaluates whether a 4-point rounded-tip dark/bright residual outline exists at (cx, cy).
 * Uses precomputed ray offsets + precomputed luminance grid for fast multi-scale scanning.
 */
function scoreBipolarOutlineWithTemplate(
  luma: Float32Array,
  w: number,
  h: number,
  cx: number,
  cy: number,
  tpl: ContourRayTemplate
): OutlineScoreResult {
  if (
    cx - tpl.rx < 4 ||
    cy - tpl.ry < 4 ||
    cx + tpl.rx > w - 4 ||
    cy + tpl.ry > h - 4
  ) {
    return {
      score: 0,
      fitScore: 0,
      minQuadHit: 0,
      bipolarEnergy: 0,
      contourHitFrac: 0,
      qScale: tpl.qScale,
      rpRatio: tpl.rpRatio,
    };
  }

  const quadHits = [0, 0, 0, 0];
  const quadCounts = [0, 0, 0, 0];
  let totalBipolar = 0;
  let totalRays = 0;
  let extRefVarSum = 0;
  let extRefCount = 0;

  let missedOuterCount = 0;
  for (let rIdx = 0; rIdx < tpl.rays.length; rIdx++) {
    const ray = tpl.rays[rIdx];
    const bx = cx + ray.dx;
    const by = cy + ray.dy;

    const lIn = lumBilinearGrid(luma, w, h, bx - 7.0 * ray.ux, by - 7.0 * ray.uy);
    const lOut = lumBilinearGrid(luma, w, h, bx + 5.5 * ray.ux, by + 5.5 * ray.uy);
    const lOut2 = lumBilinearGrid(luma, w, h, bx + 8.0 * ray.ux, by + 8.0 * ray.uy);
    const lExt = (lOut + lOut2) * 0.5;
    extRefVarSum += Math.abs(lOut2 - lOut);
    extRefCount++;

    let maxDev = 0;
    let signedDark = 0;
    let signedBright = 0;
    // Balanced offsets centered on candidate contour (inner dark stroke to outer bright fringe)
    const offsets = [-2.6, -1.3, 0.0, 1.3, 2.6];
    for (let k = 0; k < offsets.length; k++) {
      const offset = offsets[k];
      const lCur = lumBilinearGrid(luma, w, h, bx + offset * ray.ux, by + offset * ray.uy);
      const t = (offset + 7.0) / 13.0;
      const pred = lIn * (1 - t) + lExt * t;
      const dev = lCur - pred;
      const absDev = Math.abs(dev);
      if (absDev > maxDev) maxDev = absDev;
      if (dev < signedDark) signedDark = dev;
      if (dev > signedBright) signedBright = dev;
    }

    // Detect if watermark rim hides outside (+3.2..+4.6px) OR inside (-4.6..-3.4px) candidate curve
    const outMid1 = lumBilinearGrid(luma, w, h, bx + 3.2 * ray.ux, by + 3.2 * ray.uy);
    const outMid2 = lumBilinearGrid(luma, w, h, bx + 4.6 * ray.ux, by + 4.6 * ray.uy);
    const outerPeak = Math.max(Math.abs(outMid1 - lExt), Math.abs(outMid2 - lExt));
    if (outerPeak > 14 && outerPeak > maxDev * 0.55) {
      missedOuterCount++;
    }
    const inMid = lumBilinearGrid(luma, w, h, bx - 4.4 * ray.ux, by - 4.4 * ray.uy);
    if (Math.abs(inMid - lIn) > 16 && Math.abs(inMid - lIn) > maxDev * 0.72) {
      missedOuterCount++;
    }

    const hasStroke = maxDev > 10 && Math.abs(lExt - lIn) < maxDev * 2.5;
    if (hasStroke) quadHits[ray.q]++;
    quadCounts[ray.q]++;

    const bipolarBonus = signedDark < -8 && signedBright > 7 ? 1.45 : 1.0;
    totalBipolar += maxDev * bipolarBonus;
    totalRays++;
  }

  let tipHits = 0;
  let tipEnergySum = 0;
  const tipDevs = [0, 0, 0, 0];
  for (let i = 0; i < tpl.tips.length; i++) {
    const tp = tpl.tips[i];
    const ex = cx + tp.dx;
    const ey = cy + tp.dy;
    const lIn = lumBilinearGrid(luma, w, h, ex - 7.5 * tp.ux, ey - 7.5 * tp.uy);
    const lOut = lumBilinearGrid(luma, w, h, ex + 5.5 * tp.ux, ey + 5.5 * tp.uy);
    const lOut2 = lumBilinearGrid(luma, w, h, ex + 8.0 * tp.ux, ey + 8.0 * tp.uy);
    const lExt = (lOut + lOut2) * 0.5;
    let maxDev = 0;
    let tipDark = 0;
    let tipBright = 0;
    const offsets = [-1.8, -0.7, 0.0, 0.7, 1.8];
    for (let k = 0; k < offsets.length; k++) {
      const off = offsets[k];
      const lCur = lumBilinearGrid(luma, w, h, ex + off * tp.ux, ey + off * tp.uy);
      const t = (off + 7.5) / 13.5;
      const dev = lCur - (lIn * (1 - t) + lExt * t);
      const absDev = Math.abs(dev);
      if (absDev > maxDev) maxDev = absDev;
      if (dev < tipDark) tipDark = dev;
      if (dev > tipBright) tipBright = dev;
    }
    // Check if true bright tip point lies further outward or too far inward (radius overshoot)
    const beyondTip = Math.abs(lumBilinearGrid(luma, w, h, ex + 3.2 * tp.ux, ey + 3.2 * tp.uy) - lExt);
    if (beyondTip > 14 && beyondTip > maxDev * 0.6) {
      missedOuterCount += 2;
    }
    const insideTip = Math.abs(lumBilinearGrid(luma, w, h, ex - 3.6 * tp.ux, ey - 3.6 * tp.uy) - lIn);
    if (insideTip > 16 && insideTip > maxDev * 0.75) {
      missedOuterCount += 2;
    }
    // Suppress broad monotonic background highlights (e.g. fountain/reflections) without tight stroke reversal
    const tipContrast = maxDev * (tipDark < -5 && tipBright > 5 ? 1.25 : 0.75);
    if (maxDev > 10) tipHits++;
    tipDevs[i] = tipContrast;
    tipEnergySum += Math.min(36, tipContrast);
  }

  // Enforce symmetric tip balance so left/right & top/bottom arcs stay centered on all 4 tips
  const tipSymmetry =
    1 -
    clampFloat(
      (Math.abs(tipDevs[0] - tipDevs[1]) + Math.abs(tipDevs[2] - tipDevs[3])) /
        Math.max(36, tipEnergySum * 0.65),
      0,
      0.65
    );

  const quadFracs = quadCounts.map((c, i) => (c > 0 ? quadHits[i] / c : 0));
  const minQuadHit = Math.min(...quadFracs);
  const contourHitFrac = quadFracs.reduce((s, v) => s + v, 0) / 4;
  const meanBipolar = totalRays > 0 ? totalBipolar / totalRays : 0;
  const bgStepNoise = extRefCount > 0 ? extRefVarSum / extRefCount : 4;

  const snr = meanBipolar / Math.max(4.0, bgStepNoise * 1.1);
  const tipBonus = (tipHits / 4) * 0.28 + (tipEnergySum / (4 * 40)) * 0.14 + tipSymmetry * 0.08;
  const missedOuterFrac = totalRays > 0 ? missedOuterCount / (totalRays + 8) : 0;
  const outerRimPenalty = Math.max(0, missedOuterFrac - 0.12) * 0.9;
  const rawScore =
    minQuadHit * 0.34 +
    contourHitFrac * 0.2 +
    clampFloat((snr - 1.1) / 3.2, 0, 0.24) +
    tipBonus -
    outerRimPenalty;

  return {
    score: clampFloat(rawScore, 0, 1),
    fitScore: rawScore,
    minQuadHit,
    bipolarEnergy: meanBipolar,
    contourHitFrac,
    qScale: tpl.qScale,
    rpRatio: tpl.rpRatio,
  };
}

/**
 * Fallback/complementary detector for thin dark/bright residual watermark outlines anywhere
 * inside cropped/full images where interior reverse-alpha contrast has already been removed.
 */
export function detectOutlineWatermark(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number
): WatermarkDetectionResult | null {
  if (mediaWidth < 64 || mediaHeight < 64) return null;

  const luma = buildLumaGrid(rgba, mediaWidth, mediaHeight);
  const isSmallCrop = mediaWidth <= 384 && mediaHeight <= 384;
  const candidateSizes: number[] = [];
  if (isSmallCrop) {
    const maxCropSize = Math.min(128, Math.min(mediaWidth, mediaHeight) - 12);
    for (let s = 44; s <= maxCropSize; s += 8) {
      candidateSizes.push(s);
    }
  } else {
    candidateSizes.push(48, 64, 72, 82, 96);
  }

  interface CoarseHit {
    cx: number;
    cy: number;
    size: number;
    res: OutlineScoreResult;
  }

  let best: CoarseHit | null = null;
  const xStep = isSmallCrop ? 4 : 6;
  const yStep = isSmallCrop ? 4 : 6;

  // Collect scan windows: full interior for small crops <=384px, corner regions for larger images
  const windows: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  if (isSmallCrop) {
    windows.push({ x0: 28, y0: 28, x1: mediaWidth - 28, y1: mediaHeight - 28 });
  } else {
    const padWin = Math.min(280, Math.max(210, Math.round(Math.min(mediaWidth, mediaHeight) * 0.42)));
    windows.push(
      { x0: mediaWidth - padWin, y0: mediaHeight - padWin, x1: mediaWidth - 24, y1: mediaHeight - 24 },
      { x0: 24, y0: mediaHeight - padWin, x1: padWin, y1: mediaHeight - 24 },
      { x0: mediaWidth - padWin, y0: 24, x1: mediaWidth - 24, y1: padWin }
    );
  }

  const qScaleCandidates = [0.21, 0.24, 0.27];
  for (const size of candidateSizes) {
    const r = size * 0.5;
    for (const qTry of qScaleCandidates) {
      const tpl = buildContourRayTemplate(r, r, qTry, 0.045);
      for (const win of windows) {
        const cyStart = Math.max(win.y0, Math.ceil(r + 5));
        const cyEnd = Math.min(win.y1, mediaHeight - r - 5);
        const cxStart = Math.max(win.x0, Math.ceil(r + 5));
        const cxEnd = Math.min(win.x1, mediaWidth - r - 5);
        for (let cy = cyStart; cy <= cyEnd; cy += yStep) {
          for (let cx = cxStart; cx <= cxEnd; cx += xStep) {
            const res = scoreBipolarOutlineWithTemplate(luma, mediaWidth, mediaHeight, cx, cy, tpl);
            if (!best || res.fitScore > best.res.fitScore) {
              best = { cx, cy, size, res };
            }
          }
        }
      }
    }
  }

  if (!best || best.res.score < 0.52 || best.res.minQuadHit < 0.4) {
    return null;
  }

  // Fine continuous subpixel refinement around best hit (cx, cy, rx, ry, qScale, rpRatio)
  let fitCx = best.cx;
  let fitCy = best.cy;
  let fitRx = best.size * 0.5;
  let fitRy = best.size * 0.5;
  let fitQ = best.res.qScale;
  let fitRp = 0.045;
  let bestFine = scoreBipolarOutlineWithTemplate(
    luma,
    mediaWidth,
    mediaHeight,
    fitCx,
    fitCy,
    buildContourRayTemplate(fitRx, fitRy, fitQ, fitRp)
  );

  for (const step of [3.5, 2.0, 1.0, 0.5]) {
    let improved = true;
    let iter = 0;
    while (improved && iter < 10) {
      improved = false;
      iter++;
      const probes: Array<[number, number, number, number, number, number]> = [
        [fitCx - step, fitCy, fitRx, fitRy, fitQ, fitRp],
        [fitCx + step, fitCy, fitRx, fitRy, fitQ, fitRp],
        [fitCx, fitCy - step, fitRx, fitRy, fitQ, fitRp],
        [fitCx, fitCy + step, fitRx, fitRy, fitQ, fitRp],
        [fitCx, fitCy, fitRx - step * 0.5, fitRy, fitQ, fitRp],
        [fitCx, fitCy, fitRx + step * 0.5, fitRy, fitQ, fitRp],
        [fitCx, fitCy, fitRx, fitRy - step * 0.5, fitQ, fitRp],
        [fitCx, fitCy, fitRx, fitRy + step * 0.5, fitQ, fitRp],
        [fitCx, fitCy, fitRx - step * 0.5, fitRy - step * 0.5, fitQ, fitRp],
        [fitCx, fitCy, fitRx + step * 0.5, fitRy + step * 0.5, fitQ, fitRp],
        [fitCx, fitCy, fitRx, fitRy, clampFloat(fitQ - 0.015, 0.16, 0.34), fitRp],
        [fitCx, fitCy, fitRx, fitRy, clampFloat(fitQ + 0.015, 0.16, 0.34), fitRp],
        [fitCx, fitCy, fitRx, fitRy, fitQ, clampFloat(fitRp - 0.008, 0.015, 0.065)],
        [fitCx, fitCy, fitRx, fitRy, fitQ, clampFloat(fitRp + 0.008, 0.015, 0.065)],
      ];
      for (const [cx, cy, rx, ry, q, rp] of probes) {
        if (rx < 16 || ry < 16) continue;
        const r = scoreBipolarOutlineWithTemplate(
          luma,
          mediaWidth,
          mediaHeight,
          cx,
          cy,
          buildContourRayTemplate(rx, ry, q, rp)
        );
        if (r.fitScore > bestFine.fitScore + 2e-4 && r.bipolarEnergy >= bestFine.bipolarEnergy * 0.85) {
          bestFine = r;
          fitCx = cx;
          fitCy = cy;
          fitRx = rx;
          fitRy = ry;
          fitQ = q;
          fitRp = rp;
          improved = true;
        }
      }
    }
  }

  if (bestFine.score < 0.58 || bestFine.minQuadHit < 0.45) {
    return null;
  }

  const rx0 = Math.max(0, Math.round(fitCx - fitRx));
  const ry0 = Math.max(0, Math.round(fitCy - fitRy));
  const rw = Math.min(mediaWidth - rx0, Math.max(16, Math.round(fitRx * 2)));
  const rh = Math.min(mediaHeight - ry0, Math.max(16, Math.round(fitRy * 2)));

  const profileId: ConcreteWatermarkVariantId =
    rw >= 86 ? 'flow-omni-sparkle-96' : 'flow-omni-video-sparkle';
  const profile = WATERMARK_PROFILES[profileId];

  const corner: WatermarkAnchorCorner = isSmallCrop
    ? 'custom'
    : fitCx > mediaWidth * 0.5
      ? fitCy > mediaHeight * 0.5
        ? 'bottom-right'
        : 'top-right'
      : fitCy > mediaHeight * 0.5
        ? 'bottom-left'
        : 'top-left';

  const confidence = Number(clampFloat(bestFine.score, 0.62, 0.96).toFixed(3));
  const candidate: DetectionCandidate = {
    variantId: profileId,
    variantName: `${profile.name} (Outline Contour)`,
    region: { x: rx0, y: ry0, width: rw, height: rh },
    scale: Number((rw / profile.defaultWidth).toFixed(2)),
    estimatedAlphaGain: 1.0,
    gradientCorrelation: Number(bestFine.contourHitFrac.toFixed(3)),
    energyReductionRatio: Number(bestFine.minQuadHit.toFixed(3)),
    confidence,
    corner,
  };

  return {
    status: 'detected-validated',
    selectedVariant: profileId,
    selectedVariantName: 'Residual / Bipolar Sparkle Outline',
    region: { x: rx0, y: ry0, width: rw, height: rh },
    scale: candidate.scale,
    recommendedAlphaGain: 1.0,
    confidence,
    gradientCorrelation: candidate.gradientCorrelation,
    energyReductionRatio: candidate.energyReductionRatio,
    clippedPixelRatio: 0,
    detectionMode: 'bipolar-outline',
    fittedShape: {
      cx: fitCx,
      cy: fitCy,
      rx: fitRx,
      ry: fitRy,
      qScale: fitQ,
      rpRatio: fitRp,
    },
    reason: `Detected thin dark/bright sparkle outline contour at (${rx0}, ${ry0}, ${rw}×${rh}) across all 4 quadrants (${Math.round(confidence * 100)}% match) — routed to Hybrid LaMa Structure Inpainting.`,
    candidates: [candidate],
  };
}

const contourTemplateCache = new Map<string, ReturnType<typeof buildContourRayTemplate>>();

function getCachedContourRayTemplate(rx: number, ry: number, qScale: number, rpRatio: number) {
  const key = `${rx.toFixed(1)}_${ry.toFixed(1)}_${qScale.toFixed(3)}_${rpRatio.toFixed(3)}`;
  let hit = contourTemplateCache.get(key);
  if (!hit) {
    hit = buildContourRayTemplate(rx, ry, qScale, rpRatio);
    if (contourTemplateCache.size > 128) contourTemplateCache.clear();
    contourTemplateCache.set(key, hit);
  }
  return hit;
}

function computeMaskGradAndEnergy(
  luma: Float32Array,
  mediaWidth: number,
  mediaHeight: number,
  maskAlpha: Float32Array,
  rx0: number,
  ry0: number,
  rw: number,
  rh: number
): { gradCorr: number; energyReduction: number } {
  // First pass: peak squared mask gradient magnitude so we ignore sub-percent shadow tail pixels
  let maxGrad2 = 0;
  for (let my = 1; my < rh - 1; my++) {
    for (let mx = 1; mx < rw - 1; mx++) {
      const gmx = (maskAlpha[my * rw + (mx + 1)] - maskAlpha[my * rw + (mx - 1)]) * 0.5;
      const gmy = (maskAlpha[(my + 1) * rw + mx] - maskAlpha[(my - 1) * rw + mx]) * 0.5;
      const g2 = gmx * gmx + gmy * gmy;
      if (g2 > maxGrad2) maxGrad2 = g2;
    }
  }
  const minGrad2 = Math.max(1e-4, maxGrad2 * 0.1);

  let dot = 0;
  let normI = 0;
  let normM = 0;
  for (let my = 1; my < rh - 1; my++) {
    const iy = ry0 + my;
    if (iy < 1 || iy >= mediaHeight - 1) continue;
    for (let mx = 1; mx < rw - 1; mx++) {
      const ix = rx0 + mx;
      if (ix < 1 || ix >= mediaWidth - 1) continue;
      const gmx = (maskAlpha[my * rw + (mx + 1)] - maskAlpha[my * rw + (mx - 1)]) * 0.5;
      const gmy = (maskAlpha[(my + 1) * rw + mx] - maskAlpha[(my - 1) * rw + mx]) * 0.5;
      if (gmx * gmx + gmy * gmy < minGrad2) continue;
      const gix = (luma[iy * mediaWidth + (ix + 1)] - luma[iy * mediaWidth + (ix - 1)]) * 0.5;
      const giy = (luma[(iy + 1) * mediaWidth + ix] - luma[(iy - 1) * mediaWidth + ix]) * 0.5;
      dot += gix * gmx + giy * gmy;
      normI += gix * gix + giy * giy;
      normM += gmx * gmx + gmy * gmy;
    }
  }
  if (normI < 1e-3 || normM < 1e-6) return { gradCorr: 0, energyReduction: 0 };
  const gradCorr = clampFloat(dot / Math.sqrt(normI * normM), -1, 1);
  if (gradCorr <= 0) return { gradCorr, energyReduction: 0 };
  const energyReduction = clampFloat(gradCorr * gradCorr, 0, 1);
  return { gradCorr, energyReduction };
}

/**
 * Independent multiscale detector for small pale four-point Google Gemini visible
 * sparkles (portrait/landscape/square/crops, lower-right priority, WebP/JPEG tolerant).
 * Combines 4-arm vs diagonal-pocket concavity contrast, pale neutrality, AA edge symmetry,
 * and 2D gradient template residual verification.
 */
export function detectGeminiSparkle(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number
): WatermarkDetectionResult | null {
  if (mediaWidth < 48 || mediaHeight < 48) return null;

  const luma = buildLumaGrid(rgba, mediaWidth, mediaHeight);
  const spec = computeGeminiSparkleSpec(mediaWidth, mediaHeight);
  const isCrop = mediaWidth <= 420 && mediaHeight <= 420;

  // Build unique multiscale diameter list anchored around proportional aspect-aware spec
  const rawSizes = [
    spec.size,
    Math.round(spec.size * 0.78),
    Math.round(spec.size * 1.24),
    24,
    32,
    48,
    64,
  ];
  const candidateSizes = Array.from(
    new Set(
      rawSizes.filter((s) => s >= 18 && s <= Math.min(96, Math.min(mediaWidth, mediaHeight) - 10))
    )
  ).sort((a, b) => a - b);

  // Build search windows (lower-right first, then alternate corners / interior for crops)
  const windows: Array<{ x0: number; y0: number; x1: number; y1: number; corner: WatermarkAnchorCorner; prior: number }> = [];
  if (isCrop) {
    windows.push({
      x0: 14,
      y0: 14,
      x1: mediaWidth - 14,
      y1: mediaHeight - 14,
      corner: 'custom',
      prior: 0.04,
    });
  } else {
    const winW = Math.min(300, Math.max(150, Math.round(mediaWidth * 0.3)));
    const winH = Math.min(300, Math.max(150, Math.round(mediaHeight * 0.3)));
    windows.push(
      {
        x0: mediaWidth - winW,
        y0: mediaHeight - winH,
        x1: mediaWidth - 10,
        y1: mediaHeight - 10,
        corner: 'bottom-right',
        prior: 0.06,
      },
      {
        x0: 10,
        y0: mediaHeight - winH,
        x1: winW,
        y1: mediaHeight - 10,
        corner: 'bottom-left',
        prior: 0.01,
      },
      {
        x0: mediaWidth - winW,
        y0: 10,
        x1: mediaWidth - 10,
        y1: winH,
        corner: 'top-right',
        prior: 0.01,
      }
    );
  }

  const evalGeminiCandidate = (
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    qScale: number
  ): {
    score: number;
    concavityGap: number;
    tipHits: number;
    aaEdgeContrast: number;
    estimatedGain: number;
    cornerBonus: number;
  } => {
    if (cx - rx - 6 < 0 || cy - ry - 6 < 0 || cx + rx + 6 >= mediaWidth || cy + ry + 6 >= mediaHeight) {
      return { score: 0, concavityGap: 0, tipHits: 0, aaEdgeContrast: 0, estimatedGain: 1, cornerBonus: 0 };
    }

    // 1. Sample 4 diagonal concavities + 4 outer background ring reference points
    const diagR = 0.42;
    const outRing: number[] = [];
    let outChroma = 0;
    const outPts: Array<[number, number]> = [
      [cx - rx * diagR, cy - ry * diagR],
      [cx + rx * diagR, cy - ry * diagR],
      [cx - rx * diagR, cy + ry * diagR],
      [cx + rx * diagR, cy + ry * diagR],
      [cx - rx * 1.15, cy - ry * 0.44],
      [cx + rx * 1.15, cy - ry * 0.44],
      [cx - rx * 0.44, cy + ry * 1.15],
      [cx + rx * 0.44, cy + ry * 1.15],
    ];
    for (const [ox, oy] of outPts) {
      const lx = Math.max(0, Math.min(mediaWidth - 1, Math.round(ox)));
      const ly = Math.max(0, Math.min(mediaHeight - 1, Math.round(oy)));
      const p = (ly * mediaWidth + lx) * 4;
      outRing.push(lumBilinearGrid(luma, mediaWidth, mediaHeight, ox, oy));
      outChroma += Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
    }
    const bgLum = outRing.reduce((s, v) => s + v, 0) / outRing.length;
    const bgMad = outRing.reduce((s, v) => s + Math.abs(v - bgLum), 0) / outRing.length;
    const bgChromaMean = outChroma / outRing.length;

    // 2. Sample center core inside 4-point star
    const corePts: Array<[number, number]> = [
      [cx, cy],
      [cx - rx * 0.16, cy],
      [cx + rx * 0.16, cy],
      [cx, cy - ry * 0.16],
      [cx, cy + ry * 0.16],
    ];
    let coreLum = 0;
    let coreChroma = 0;
    for (const [px, py] of corePts) {
      coreLum += lumBilinearGrid(luma, mediaWidth, mediaHeight, px, py);
      const ix = Math.round(px);
      const iy = Math.round(py);
      const p = (iy * mediaWidth + ix) * 4;
      coreChroma += Math.max(rgba[p], rgba[p + 1], rgba[p + 2]) - Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
    }
    coreLum /= corePts.length;
    coreChroma /= corePts.length;

    const diagMean = (outRing[0] + outRing[1] + outRing[2] + outRing[3]) * 0.25;
    const concavityGap = coreLum - diagMean;
    if (concavityGap < 4.5) {
      return { score: 0, concavityGap, tipHits: 0, aaEdgeContrast: 0, estimatedGain: 1, cornerBonus: 0 };
    }

    // 3. Check cardinal arm extension vs equal-radius diagonal pockets (rejects smooth blobs/sine waves)
    const armFracs = [0.46, 0.62, 0.76];
    const armDeltas = [0, 0, 0, 0];
    const tipVectors: Array<[number, number]> = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    let tipHits = 0;
    let armMidSum = 0;
    for (let t = 0; t < 4; t++) {
      const [ux, uy] = tipVectors[t];
      const l58 = lumBilinearGrid(luma, mediaWidth, mediaHeight, cx + ux * rx * 0.56, cy + uy * ry * 0.56);
      armMidSum += l58;
      let bestArm = 0;
      for (const f of armFracs) {
        const al = lumBilinearGrid(luma, mediaWidth, mediaHeight, cx + ux * rx * f, cy + uy * ry * f);
        bestArm = Math.max(bestArm, al - diagMean);
      }
      armDeltas[t] = bestArm;
      if (bestArm > Math.max(3.5, bgMad * 0.65)) tipHits++;
    }
    const armMidMean = armMidSum * 0.25;
    if (armMidMean - diagMean < Math.max(2.2, concavityGap * 0.14)) {
      return { score: 0, concavityGap, tipHits: 0, aaEdgeContrast: 0, estimatedGain: 1, cornerBonus: 0 };
    }

    const minArm = Math.min(...armDeltas);
    const maxArm = Math.max(...armDeltas);
    const armSymmetry = maxArm > 1 ? 1 - clampFloat((maxArm - minArm) / Math.max(18, concavityGap * 1.4), 0, 1) : 0;

    // 4. Radial AA edge correlation along cached concave curve normals
    const tpl = getCachedContourRayTemplate(rx, ry, qScale, 0.042);
    let edgeStepSum = 0;
    let edgeAgree = 0;
    for (let i = 0; i < tpl.rays.length; i++) {
      const ray = tpl.rays[i];
      const bx = cx + ray.dx;
      const by = cy + ray.dy;
      const lIn = lumBilinearGrid(luma, mediaWidth, mediaHeight, bx - 1.25 * ray.ux, by - 1.25 * ray.uy);
      const lOut = lumBilinearGrid(luma, mediaWidth, mediaHeight, bx + 2.0 * ray.ux, by + 2.0 * ray.uy);
      const diff = lIn - lOut;
      if (diff > 2.0) edgeAgree++;
      edgeStepSum += clampFloat(diff / 20, -0.5, 1.2);
    }
    const edgeFrac = edgeAgree / tpl.rays.length;
    const aaEdgeContrast = edgeStepSum / tpl.rays.length;

    const palePenalty =
      coreChroma > bgChromaMean + 18 ? clampFloat((coreChroma - bgChromaMean - 18) / 45, 0, 0.35) : 0;

    const snr = concavityGap / Math.max(4.5, bgMad * 1.25);
    const snrScore = clampFloat((snr - 0.8) / 4.0, 0, 1);

    const bgDiff = Math.max(18, 250 - bgLum);
    const rawEstAlpha = clampFloat(concavityGap / bgDiff, 0.2, 0.95);
    const estimatedGain = Number(clampFloat(rawEstAlpha / 0.48, 0.55, 1.45).toFixed(2));

    const score = clampFloat(
      edgeFrac * 0.34 +
        snrScore * 0.26 +
        (tipHits / 4) * 0.22 +
        armSymmetry * 0.12 +
        clampFloat(aaEdgeContrast, 0, 1) * 0.06 -
        palePenalty,
      0,
      1
    );

    return { score, concavityGap, tipHits, aaEdgeContrast, estimatedGain, cornerBonus: 0 };
  };

  let best: {
    cx: number;
    cy: number;
    rx: number;
    ry: number;
    qScale: number;
    score: number;
    totalScore: number;
    tipHits: number;
    concavityGap: number;
    estimatedGain: number;
    corner: WatermarkAnchorCorner;
  } | null = null;

  for (const win of windows) {
    if (best && best.corner === 'bottom-right' && best.score >= 0.72 && best.tipHits === 4) {
      break;
    }
    for (const size of candidateSizes) {
      const r = size * 0.5;
      const step = size <= 36 ? 2 : 3;
      const cyStart = Math.max(win.y0, Math.ceil(r + 6));
      const cyEnd = Math.min(win.y1, mediaHeight - r - 6);
      const cxStart = Math.max(win.x0, Math.ceil(r + 6));
      const cxEnd = Math.min(win.x1, mediaWidth - r - 6);
      const diagOff = Math.round(r * 0.42);
      const armOff = Math.round(r * 0.52);

      for (let cy = cyStart; cy <= cyEnd; cy += step) {
        const iy = Math.round(cy);
        const yD1 = (iy - diagOff) * mediaWidth;
        const yD2 = (iy + diagOff) * mediaWidth;
        const yC = iy * mediaWidth;
        const yA1 = (iy - armOff) * mediaWidth;
        const yA2 = (iy + armOff) * mediaWidth;

        for (let cx = cxStart; cx <= cxEnd; cx += step) {
          const ix = Math.round(cx);
          // 9-lookup ultra-fast star concavity pre-filter (eliminates smooth blobs & noise in nanoseconds)
          const dMean =
            (luma[yD1 + ix - diagOff] +
              luma[yD1 + ix + diagOff] +
              luma[yD2 + ix - diagOff] +
              luma[yD2 + ix + diagOff]) *
            0.25;
          const coreL = luma[yC + ix];
          if (coreL - dMean < 4.0) continue;
          const aMean =
            (luma[yC + ix - armOff] +
              luma[yC + ix + armOff] +
              luma[yA1 + ix] +
              luma[yA2 + ix]) *
            0.25;
          if (aMean - dMean < 1.5) continue;

          const ev = evalGeminiCandidate(cx, cy, r, r, 0.195);
          const totalScore = ev.score + win.prior - Math.abs(size - spec.size) / 280;
          if (ev.score >= 0.36 && ev.tipHits >= 3 && (!best || totalScore > best.totalScore)) {
            best = {
              cx,
              cy,
              rx: r,
              ry: r,
              qScale: 0.195,
              score: ev.score,
              totalScore,
              tipHits: ev.tipHits,
              concavityGap: ev.concavityGap,
              estimatedGain: ev.estimatedGain,
              corner: win.corner,
            };
          }
        }
      }
    }
  }

  if (!best) return null;

  // Subpixel coordinate refinement (+-2 -> 0.5 px) across (cx, cy, radius, qScale)
  for (const step of [2.0, 1.0, 0.5]) {
    let improved = true;
    let iter = 0;
    while (improved && iter < 8) {
      improved = false;
      iter++;
      const probes: Array<[number, number, number, number]> = [
        [best.cx - step, best.cy, best.rx, best.qScale],
        [best.cx + step, best.cy, best.rx, best.qScale],
        [best.cx, best.cy - step, best.rx, best.qScale],
        [best.cx, best.cy + step, best.rx, best.qScale],
        [best.cx, best.cy, best.rx - step * 0.5, best.qScale],
        [best.cx, best.cy, best.rx + step * 0.5, best.qScale],
        [best.cx, best.cy, best.rx, clampFloat(best.qScale - 0.015, 0.16, 0.25)],
        [best.cx, best.cy, best.rx, clampFloat(best.qScale + 0.015, 0.16, 0.25)],
      ];
      for (const [cx, cy, r, q] of probes) {
        if (r < 9 || r > 52) continue;
        const ev = evalGeminiCandidate(cx, cy, r, r, q);
        if (ev.score > best.score + 0.002 && ev.tipHits >= 3) {
          best = {
            ...best,
            cx,
            cy,
            rx: r,
            ry: r,
            qScale: q,
            score: ev.score,
            tipHits: ev.tipHits,
            concavityGap: ev.concavityGap,
            estimatedGain: ev.estimatedGain,
          };
          improved = true;
        }
      }
    }
  }

  if (best.score < 0.42 || best.tipHits < 3) return null;

  const rw = Math.max(12, Math.round(best.rx * 2));
  const rh = Math.max(12, Math.round(best.ry * 2));
  const rx0 = Math.max(0, Math.min(mediaWidth - rw, Math.round(best.cx - best.rx)));
  const ry0 = Math.max(0, Math.min(mediaHeight - rh, Math.round(best.cy - best.ry)));
  const profile = WATERMARK_PROFILES['gemini-sparkle'];
  const templateMask = profile.buildMask(rw, rh);
  const gradEnergy = computeMaskGradAndEnergy(
    luma,
    mediaWidth,
    mediaHeight,
    templateMask.alpha,
    rx0,
    ry0,
    rw,
    rh
  );
  if (gradEnergy.gradCorr < 0.36 || gradEnergy.energyReduction < 0.13) {
    return null;
  }

  const scale = Number((rw / Math.max(1, spec.size)).toFixed(2));
  const fusedConf =
    best.score * 0.44 + gradEnergy.gradCorr * 0.42 + gradEnergy.energyReduction * 0.14;
  const confidence = Number(clampFloat(fusedConf, 0.42, 0.96).toFixed(3));
  const validated = confidence >= 0.56 && best.tipHits >= 3 && gradEnergy.gradCorr >= 0.42;

  const candidate: DetectionCandidate = {
    variantId: 'gemini-sparkle',
    variantName: profile.name,
    region: { x: rx0, y: ry0, width: rw, height: rh },
    scale,
    estimatedAlphaGain: best.estimatedGain,
    gradientCorrelation: Number(gradEnergy.gradCorr.toFixed(3)),
    energyReductionRatio: Number(gradEnergy.energyReduction.toFixed(3)),
    confidence,
    corner: best.corner,
  };

  return {
    status: validated ? 'detected-validated' : 'uncertain-calibration-recommended',
    selectedVariant: 'gemini-sparkle',
    selectedVariantName: profile.name,
    region: { x: rx0, y: ry0, width: rw, height: rh },
    scale,
    recommendedAlphaGain: best.estimatedGain,
    confidence,
    gradientCorrelation: candidate.gradientCorrelation,
    energyReductionRatio: candidate.energyReductionRatio,
    clippedPixelRatio: 0,
    detectionMode: 'translucent-alpha',
    fittedShape: {
      cx: best.cx,
      cy: best.cy,
      rx: best.rx,
      ry: best.ry,
      qScale: best.qScale,
      rpRatio: 0.042,
    },
    reason: validated
      ? `Matched Google Gemini Visible Sparkle at (${rx0}, ${ry0}, ${rw}×${rh}) with ${Math.round(confidence * 100)}% 4-point pale star symmetry.`
      : `Partial Gemini sparkle match (${Math.round(confidence * 100)}%). Verify mask overlay or brush selection before exporting.`,
    candidates: [candidate],
  };
}

/**
 * Dilates a boolean mask by integer radius `rad` pixels cleanly inside (w x h).
 */
function dilateMaskBox(src: Uint8Array, w: number, h: number, rad: number): Uint8Array {
  if (rad <= 0) return new Uint8Array(src);
  const out = new Uint8Array(src.length);
  const r2 = rad * rad + 0.5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (src[y * w + x]) {
        out[y * w + x] = 1;
        continue;
      }
      let hit = 0;
      const yLo = Math.max(0, y - rad);
      const yHi = Math.min(h - 1, y + rad);
      const xLo = Math.max(0, x - rad);
      const xHi = Math.min(w - 1, x + rad);
      for (let ny = yLo; ny <= yHi && !hit; ny++) {
        const dy = ny - y;
        for (let nx = xLo; nx <= xHi; nx++) {
          const dx = nx - x;
          if (dx * dx + dy * dy <= r2 && src[ny * w + nx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * w + x] = hit;
    }
  }
  return out;
}

/**
 * Constructs the 3 separate reconstruction mask layers (`mainMask`, `aaEdgeMask`, `safetyMask`)
 * plus combined binary & soft masks for an image and calibration/detection pair.
 */
export function buildWatermarkMaskLayers(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number,
  calibration: WatermarkCalibration,
  detection?: WatermarkDetectionResult
): WatermarkMaskLayers {
  const variantId: ConcreteWatermarkVariantId =
    calibration.variantId === 'auto'
      ? detection?.selectedVariant ??
        (mediaWidth > 1024 && mediaHeight > 1024 ? 'flow-omni-sparkle-96' : 'flow-omni-sparkle-48')
      : calibration.variantId;
  const profile = WATERMARK_PROFILES[variantId];

  // Determine base watermark box
  let baseRegion: WatermarkRegion;
  if (calibration.anchor === 'custom' && calibration.customRegion) {
    const rw = Math.max(8, Math.min(mediaWidth, Math.round(calibration.customRegion.width)));
    const rh = Math.max(8, Math.min(mediaHeight, Math.round(calibration.customRegion.height)));
    const rx = Math.max(0, Math.min(mediaWidth - rw, Math.round(calibration.customRegion.x)));
    const ry = Math.max(0, Math.min(mediaHeight - rh, Math.round(calibration.customRegion.y)));
    baseRegion = { x: rx, y: ry, width: rw, height: rh };
  } else if (detection && calibration.variantId === 'auto') {
    const rw = Math.max(8, Math.round(detection.region.width * (calibration.scale / Math.max(0.2, detection.scale))));
    const rh = Math.max(8, Math.round(detection.region.height * (calibration.scale / Math.max(0.2, detection.scale))));
    const cx = detection.region.x + detection.region.width * 0.5 + calibration.offsetX;
    const cy = detection.region.y + detection.region.height * 0.5 + calibration.offsetY;
    baseRegion = {
      x: Math.max(0, Math.min(mediaWidth - rw, Math.round(cx - rw * 0.5))),
      y: Math.max(0, Math.min(mediaHeight - rh, Math.round(cy - rh * 0.5))),
      width: rw,
      height: rh,
    };
  } else {
    baseRegion = computeCornerRegion(
      mediaWidth,
      mediaHeight,
      profile,
      calibration.anchor,
      calibration.scale,
      calibration.offsetX,
      calibration.offsetY
    );
  }

  // Expand working region if user painted outside base box with manual brush
  const expansion = Math.max(0, Math.min(6, Math.round(calibration.maskExpansion ?? 2)));
  const edgeRemoval = clampFloat(calibration.edgeRemoval ?? 75, 0, 100);
  const pad = Math.max(10, expansion + 8);

  let minX = Math.max(0, baseRegion.x - pad);
  let minY = Math.max(0, baseRegion.y - pad);
  let maxX = Math.min(mediaWidth - 1, baseRegion.x + baseRegion.width + pad);
  let maxY = Math.min(mediaHeight - 1, baseRegion.y + baseRegion.height + pad);

  const manual = calibration.manualBrushMask;
  if (manual && manual.width === mediaWidth && manual.height === mediaHeight) {
    for (let y = 0; y < mediaHeight; y++) {
      for (let x = 0; x < mediaWidth; x++) {
        if (manual.addMask[y * mediaWidth + x]) {
          if (x - 4 < minX) minX = Math.max(0, x - 4);
          if (x + 4 > maxX) maxX = Math.min(mediaWidth - 1, x + 4);
          if (y - 4 < minY) minY = Math.max(0, y - 4);
          if (y + 4 > maxY) maxY = Math.min(mediaHeight - 1, y + 4);
        }
      }
    }
  }

  const region: WatermarkRegion = {
    x: minX,
    y: minY,
    width: Math.max(8, maxX - minX + 1),
    height: Math.max(8, maxY - minY + 1),
  };

  const ww = region.width;
  const wh = region.height;
  const total = ww * wh;

  const mainMask = new Float32Array(total);
  const aaEdgeMask = new Float32Array(total);
  const safetyMask = new Float32Array(total);
  const alphaMap = new Float32Array(total);
  const logoR = new Float32Array(total);
  const logoG = new Float32Array(total);
  const logoB = new Float32Array(total);
  const combinedSoft = new Float32Array(total);
  const combinedBinary = new Uint8Array(total);

  const detectionMode = detection?.detectionMode ?? 'translucent-alpha';
  const useFitted =
    detectionMode === 'bipolar-outline' &&
    detection?.fittedShape &&
    calibration.anchor !== 'custom' &&
    calibration.variantId === 'auto';
  const scaleMul =
    useFitted && detection
      ? calibration.scale / Math.max(0.2, detection.scale)
      : 1;
  const cx = useFitted && detection?.fittedShape
    ? detection.fittedShape.cx + calibration.offsetX - region.x
    : baseRegion.x - region.x + baseRegion.width * 0.5;
  const cy = useFitted && detection?.fittedShape
    ? detection.fittedShape.cy + calibration.offsetY - region.y
    : baseRegion.y - region.y + baseRegion.height * 0.5;
  const rx = useFitted && detection?.fittedShape
    ? detection.fittedShape.rx * scaleMul
    : baseRegion.width * 0.5;
  const ry = useFitted && detection?.fittedShape
    ? detection.fittedShape.ry * scaleMul
    : baseRegion.height * 0.5;

  // Use subpixel fitted rounded-tip Bezier SDF centered in working box
  const tbl = buildSparkleCurveTable(
    rx,
    ry,
    useFitted && detection?.fittedShape ? detection.fittedShape.qScale : (profile.qScale ?? 0.225),
    useFitted && detection?.fittedShape ? detection.fittedShape.rpRatio : (profile.rpRatio ?? 0.045)
  );
  const sdMap = new Float32Array(total);
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      sdMap[y * ww + x] = sparkleSignedDistanceWithTable(x + 0.5, y + 0.5, cx, cy, tbl);
    }
  }

  if (detectionMode === 'bipolar-outline') {
    // Detect if deep interior center (well inside stroke band) is uncontaminated background so
    // LaMa can anchor on BOTH inner and outer background instead of hallucinating waves across a huge hole.
    const contourOuter = 1.65 + (edgeRemoval / 100) * 1.65;
    const contourInner = 3.85 + (edgeRemoval / 100) * 1.65;
    const clearInnerLimit = -(contourInner + expansion + 0.5);

    const deepLums: number[] = [];
    for (let y = 2; y < wh - 2; y++) {
      for (let x = 2; x < ww - 2; x++) {
        if (sdMap[y * ww + x] < clearInnerLimit) {
          deepLums.push(lumAt(rgba, mediaWidth, mediaHeight, region.x + x, region.y + y));
        }
      }
    }
    let keepCleanCenterIsland = false;
    let centerMed = 0;
    if (deepLums.length >= 48 && Math.min(rx, ry) >= 22) {
      const sorted = deepLums.slice().sort((a, b) => a - b);
      centerMed = sorted[Math.floor(sorted.length * 0.5)];
      const devs = sorted.map((v) => Math.abs(v - centerMed)).sort((a, b) => a - b);
      const mad = devs[Math.floor(devs.length * 0.5)];
      keepCleanCenterIsland = mad < 6.5;
    }

    const rawCore = new Uint8Array(total);
    for (let y = 2; y < wh - 2; y++) {
      for (let x = 2; x < ww - 2; x++) {
        const idx = y * ww + x;
        const sd = sdMap[idx];
        logoR[idx] = 255;
        logoG[idx] = 255;
        logoB[idx] = 255;

        if (sd > contourOuter + 3.2) continue;

        if (sd <= contourOuter) {
          if (keepCleanCenterIsland && sd < -(contourInner + 0.5)) {
            const lCenter = lumAt(rgba, mediaWidth, mediaHeight, region.x + x, region.y + y);
            if (Math.abs(lCenter - centerMed) <= 10 && sd < clearInnerLimit) {
              // Clean interior background island: keep unmasked so inpainting anchors inside as well as outside
              continue;
            }
          }
          if (sd >= -contourInner || !keepCleanCenterIsland) {
            rawCore[idx] = 1;
            mainMask[idx] = 1.0;
            if (sd >= -contourInner * 0.85) {
              aaEdgeMask[idx] = 1.0;
            }
            continue;
          }
        }

        // Check inner/outer fringe halo anomaly
        const gx = (sdMap[idx + 1] - sdMap[idx - 1]) * 0.5;
        const gy = (sdMap[idx + ww] - sdMap[idx - ww]) * 0.5;
        const glen = Math.hypot(gx, gy) || 1;
        const ux = gx / glen;
        const uy = gy / glen;

        const inDist = Math.max(2.5, 5.0 + sd);
        const outDist = Math.max(2.5, 5.0 - sd);
        const lIn = lumAt(rgba, mediaWidth, mediaHeight, region.x + x - inDist * ux, region.y + y - inDist * uy);
        const lOut = lumAt(rgba, mediaWidth, mediaHeight, region.x + x + outDist * ux, region.y + y + outDist * uy);
        const t = inDist / (inDist + outDist);
        const bgPred = lIn * (1 - t) + lOut * t;
        const lCur = lumAt(rgba, mediaWidth, mediaHeight, region.x + x, region.y + y);
        const dev = Math.abs(lCur - bgPred);

        if (dev > 6.5 && (sd >= -contourInner || !keepCleanCenterIsland || Math.abs(lCur - centerMed) > 10)) {
          rawCore[idx] = 1;
          mainMask[idx] = clampFloat((dev - 5) / 12, 0.45, 1.0);
        }
        if (sd >= -contourInner * 0.9) {
          aaEdgeMask[idx] = Math.max(aaEdgeMask[idx], 1 - clampFloat((sd - contourOuter) / 2.2, 0, 1));
        }
      }
    }

    // Dilate core contour by maskExpansion (capped off clean center island if present)
    const safetyDilated = dilateMaskBox(rawCore, ww, wh, Math.max(1, expansion));
    for (let i = 0; i < total; i++) {
      if (safetyDilated[i] && !rawCore[i]) {
        if (keepCleanCenterIsland && sdMap[i] < clearInnerLimit) continue;
        safetyMask[i] = 0.85;
      }
      if (aaEdgeMask[i] > 0.2 && !rawCore[i]) {
        if (keepCleanCenterIsland && sdMap[i] < clearInnerLimit) continue;
        safetyMask[i] = Math.max(safetyMask[i], aaEdgeMask[i]);
      }
    }
  } else {
    // Semi-transparent alpha profile layers
    const mask = profile.buildMask(baseRegion.width, baseRegion.height);
    const ox = baseRegion.x - region.x;
    const oy = baseRegion.y - region.y;
    const edgeBandWidth = 1.15 + (edgeRemoval / 100) * 1.25;

    for (let my = 0; my < baseRegion.height; my++) {
      for (let mx = 0; mx < baseRegion.width; mx++) {
        const dstIdx = (oy + my) * ww + (ox + mx);
        const mIdx = my * mask.width + mx;
        const rawA = clampFloat(mask.alpha[mIdx] * calibration.alphaGain, 0, 0.99);
        alphaMap[dstIdx] = rawA;
        logoR[dstIdx] = mask.logoR[mIdx];
        logoG[dstIdx] = mask.logoG[mIdx];
        logoB[dstIdx] = mask.logoB[mIdx];

        if (rawA > 0.002) {
          mainMask[dstIdx] = clampFloat(rawA / Math.max(0.25, profile.baseAlpha), 0, 1);
        }
        if (rawA > 0.78) {
          safetyMask[dstIdx] = 1.0;
        }
      }
    }

    for (let y = 0; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        const idx = y * ww + x;
        const sd = sdMap[idx];
        if (Math.abs(sd) <= edgeBandWidth) {
          aaEdgeMask[idx] = 1 - clampFloat(Math.abs(sd) / edgeBandWidth, 0, 1);
        }
        const gx = region.x + x;
        const gy = region.y + y;
        const p = (gy * mediaWidth + gx) * 4;
        const minC = Math.min(rgba[p], rgba[p + 1], rgba[p + 2]);
        if (alphaMap[idx] > 0.35 && minC >= 252) {
          safetyMask[idx] = 1.0;
        }
      }
    }

    if (expansion > 0) {
      const seed = new Uint8Array(total);
      for (let i = 0; i < total; i++) {
        if (safetyMask[i] > 0.45) seed[i] = 1;
      }
      const dil = dilateMaskBox(seed, ww, wh, expansion);
      for (let i = 0; i < total; i++) {
        if (dil[i]) safetyMask[i] = Math.max(safetyMask[i], 0.9);
      }
    }
  }

  // Merge user manual brush additions & erasures strictly in image space
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const idx = y * ww + x;
      const gx = region.x + x;
      const gy = region.y + y;
      const mIdx = gy * mediaWidth + gx;
      const manuallyErased =
        Boolean(manual && manual.width === mediaWidth && manual.height === mediaHeight && manual.eraseMask[mIdx]);
      const manuallyAdded =
        Boolean(manual && manual.width === mediaWidth && manual.height === mediaHeight && manual.addMask[mIdx]);

      if (manuallyErased) {
        mainMask[idx] = 0;
        aaEdgeMask[idx] = 0;
        safetyMask[idx] = 0;
        alphaMap[idx] = 0;
        combinedBinary[idx] = 0;
        combinedSoft[idx] = 0;
        continue;
      }

      if (manuallyAdded) {
        safetyMask[idx] = 1.0;
      }

      const isInpainted =
        manuallyAdded ||
        safetyMask[idx] > 0.35 ||
        (profile.family === 'gemini' && (mainMask[idx] > 0.2 || aaEdgeMask[idx] > 0.35)) ||
        (detectionMode === 'bipolar-outline' && (mainMask[idx] > 0.25 || aaEdgeMask[idx] > 0.25));

      combinedBinary[idx] = isInpainted ? 1 : 0;
      combinedSoft[idx] = clampFloat(
        Math.max(mainMask[idx], aaEdgeMask[idx] * 0.85, safetyMask[idx]),
        0,
        1
      );
    }
  }

  return {
    region,
    mainMask,
    aaEdgeMask,
    safetyMask,
    combinedBinary,
    combinedSoft,
    alphaMap,
    logoR,
    logoG,
    logoB,
    detectionMode,
  };
}
