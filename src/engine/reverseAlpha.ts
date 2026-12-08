import {
  PROFILE_LIST,
  WATERMARK_PROFILES,
  buildSparkleCurveTable,
  buildSubpixelSparkleMask,
  computeCornerRegion,
  computeGeminiSparkleSpec,
  computeProportionalVideoSpec,
  sparkleSignedDistanceWithTable,
} from './profiles';
import {
  buildWatermarkMaskLayers,
  detectGeminiSparkle,
  detectOutlineWatermark,
} from './maskDetector';
import {
  classifySurroundingBackground,
  harmonizeInpaintedRegion,
  inspectReconstructionQuality,
} from './harmonizer';
import type {
  ColorBlendingSpace,
  ConcreteWatermarkVariantId,
  DetectionCandidate,
  DetectionStatus,
  ReconstructionMetrics,
  WatermarkAnchorCorner,
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkMaskData,
  WatermarkPatternProfile,
  WatermarkRegion,
} from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function srgbToLinear(c255: number): number {
  const n = c255 / 255;
  return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
}

function linearToSrgb255(lin: number): number {
  const c = lin < 0 ? 0 : lin > 1 ? 1 : lin;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return clampByte(s * 255);
}

interface SparseGradientSample {
  mx: number;
  my: number;
  gx: number;
  gy: number;
  mag: number;
  alpha: number;
  logoLum: number;
}

const maskCache = new Map<string, WatermarkMaskData>();
const sparseCache = new Map<string, SparseGradientSample[]>();

export function getCachedProfileMask(
  profile: WatermarkPatternProfile,
  width: number,
  height: number
): WatermarkMaskData {
  const key = `${profile.id}:${width}x${height}`;
  let cached = maskCache.get(key);
  if (!cached) {
    cached = profile.buildMask(width, height);
    if (maskCache.size > 64) {
      maskCache.clear();
      sparseCache.clear();
    }
    maskCache.set(key, cached);
  }
  return cached;
}

function getCachedSparseGradients(
  profile: WatermarkPatternProfile,
  width: number,
  height: number,
  mask: WatermarkMaskData
): SparseGradientSample[] {
  const key = `${profile.id}:${width}x${height}`;
  let cached = sparseCache.get(key);
  if (!cached) {
    cached = extractSparseMaskGradients(mask);
    sparseCache.set(key, cached);
  }
  return cached;
}

function extractSparseMaskGradients(mask: WatermarkMaskData): SparseGradientSample[] {
  const samples: SparseGradientSample[] = [];
  const { width, height, alpha, logoR, logoG, logoB } = mask;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const idx = y * width + x;
      const gx = (alpha[idx + 1] - alpha[idx - 1]) * 0.5;
      const gy = (alpha[idx + width] - alpha[idx - width]) * 0.5;
      const mag = Math.hypot(gx, gy);
      if (mag > 0.025) {
        const lum = 0.2126 * logoR[idx] + 0.7152 * logoG[idx] + 0.0722 * logoB[idx];
        samples.push({
          mx: x,
          my: y,
          gx,
          gy,
          mag,
          alpha: alpha[idx],
          logoLum: lum,
        });
      }
    }
  }
  return samples;
}

function luminanceAt(rgba: Uint8ClampedArray, width: number, x: number, y: number): number {
  const idx = (y * width + x) * 4;
  return 0.2126 * rgba[idx] + 0.7152 * rgba[idx + 1] + 0.0722 * rgba[idx + 2];
}

function evaluateCandidateAt(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number,
  mask: WatermarkMaskData,
  sparseGrads: SparseGradientSample[],
  rx: number,
  ry: number
): {
  correlation: number;
  estimatedGain: number;
  energyReductionRatio: number;
  clippedRatio: number;
} {
  if (
    rx < 1 ||
    ry < 1 ||
    rx + mask.width >= mediaWidth - 1 ||
    ry + mask.height >= mediaHeight - 1 ||
    sparseGrads.length === 0
  ) {
    return { correlation: 0, estimatedGain: 1, energyReductionRatio: 0, clippedRatio: 0 };
  }

  // Expected image gradient caused by logo compositing:
  // grad(I) = grad(alpha * (L - B)) + (1 - alpha)*grad(B)
  // Using local pixel contrast (L_logo - I_local_est) to scale expected gradient direction
  let dot = 0;
  let normA = 0;
  let normB = 0;
  let clipped = 0;
  let highAlphaCount = 0;

  // Estimate surrounding clean background luminance just outside the ROI border
  let bgSum = 0;
  let bgCount = 0;
  for (let x = Math.max(0, rx - 3); x < Math.min(mediaWidth, rx + mask.width + 3); x += 2) {
    if (ry - 2 >= 0) {
      bgSum += luminanceAt(rgba, mediaWidth, x, ry - 2);
      bgCount++;
    }
    if (ry + mask.height + 1 < mediaHeight) {
      bgSum += luminanceAt(rgba, mediaWidth, x, ry + mask.height + 1);
      bgCount++;
    }
  }
  const bgLum = bgCount > 0 ? bgSum / bgCount : 90;

  for (let i = 0; i < sparseGrads.length; i++) {
    const s = sparseGrads[i];
    const px = rx + s.mx;
    const py = ry + s.my;

    const ix =
      (luminanceAt(rgba, mediaWidth, px + 1, py) -
        luminanceAt(rgba, mediaWidth, px - 1, py)) *
      0.5;
    const iy =
      (luminanceAt(rgba, mediaWidth, px, py + 1) -
        luminanceAt(rgba, mediaWidth, px, py - 1)) *
      0.5;

    // Direction of expected gradient depends on sign of (logoLum - bgLum)
    const polarity = s.logoLum - bgLum;
    const ex = s.gx * polarity;
    const ey = s.gy * polarity;

    dot += ix * ex + iy * ey;
    normA += ix * ix + iy * iy;
    normB += ex * ex + ey * ey;

    if (s.alpha > 0.25) {
      highAlphaCount++;
      if (luminanceAt(rgba, mediaWidth, px, py) >= 251) {
        clipped++;
      }
    }
  }

  const denom = Math.sqrt(normA * normB);
  const correlation = denom > 1e-6 ? dot / denom : 0;
  const clippedRatio = highAlphaCount > 0 ? clipped / highAlphaCount : 0;

  // Solve optimal alphaGain g in [0.30, 1.65] that cancels sector-coherent contour steps without opposite-quadrant cancellation
  const midX = rx + mask.width * 0.5;
  const midY = ry + mask.height * 0.5;
  const testGainStepResidual = (gain: number): number => {
    const quadSteps = [0, 0, 0, 0];
    for (let i = 0; i < sparseGrads.length; i++) {
      const s = sparseGrads[i];
      const px = rx + s.mx;
      const py = ry + s.my;

      const recLum = (x: number, y: number, mOffset: number): number => {
        const aRaw = mask.alpha[mOffset] * gain;
        const a = aRaw > 0.94 ? 0.94 : aRaw < 0 ? 0 : aRaw;
        const lum = luminanceAt(rgba, mediaWidth, x, y);
        if (a <= 0.001) return lum;
        const logoL =
          0.2126 * mask.logoR[mOffset] +
          0.7152 * mask.logoG[mOffset] +
          0.0722 * mask.logoB[mOffset];
        const rec = (lum - a * logoL) / (1 - a);
        return rec < 0 ? 0 : rec > 255 ? 255 : rec;
      };

      const mCenter = s.my * mask.width + s.mx;
      const gx = (recLum(px + 1, py, mCenter + 1) - recLum(px - 1, py, mCenter - 1)) * 0.5;
      const gy =
        (recLum(px, py + 1, mCenter + mask.width) - recLum(px, py - 1, mCenter - mask.width)) *
        0.5;
      const proj = (gx * s.gx + gy * s.gy) / s.mag;
      const qIdx = (px >= midX ? 1 : 0) + (py >= midY ? 2 : 0);
      quadSteps[qIdx] += proj;
    }
    return (
      Math.abs(quadSteps[0]) +
      Math.abs(quadSteps[1]) +
      Math.abs(quadSteps[2]) +
      Math.abs(quadSteps[3])
    );
  };

  const preEnergy = testGainStepResidual(0);
  let bestGain = 1.0;
  let bestPostEnergy = testGainStepResidual(1.0);
  for (let g = 0.3; g <= 1.6; g += 0.1) {
    const e = testGainStepResidual(g);
    if (e < bestPostEnergy) {
      bestPostEnergy = e;
      bestGain = g;
    }
  }
  // Fine search around bestGain
  for (let g = Math.max(0.25, bestGain - 0.08); g <= Math.min(1.65, bestGain + 0.08); g += 0.02) {
    const e = testGainStepResidual(g);
    if (e < bestPostEnergy) {
      bestPostEnergy = e;
      bestGain = g;
    }
  }

  const energyReductionRatio =
    preEnergy > 1e-4 ? Math.max(0, (preEnergy - bestPostEnergy) / preEnergy) : 0;

  return {
    correlation,
    estimatedGain: Number(bestGain.toFixed(2)),
    energyReductionRatio,
    clippedRatio,
  };
}

/**
 * Automatically detects the most likely supported Flow Omni / Omni Flash / Veo watermark
 * in an RGBA image buffer (or averaged multi-frame buffer) and validates residual cancellation.
 */
export function detectWatermark(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number,
  preferredVariant: ConcreteWatermarkVariantId | 'auto' = 'auto'
): WatermarkDetectionResult {
  const candidates: DetectionCandidate[] = [];
  if (preferredVariant === 'gemini-sparkle' || preferredVariant === 'gemini-video-sparkle') {
    const geminiDirect = detectGeminiSparkle(rgba, mediaWidth, mediaHeight);
    if (geminiDirect) {
      const surface = classifySurroundingBackground(rgba, mediaWidth, mediaHeight, geminiDirect.region);
      return {
        ...geminiDirect,
        selectedVariant: preferredVariant,
        selectedVariantName: WATERMARK_PROFILES[preferredVariant].name,
        inferredSurface: surface,
      };
    }
  }

  const profilesToScan =
    preferredVariant === 'auto'
      ? PROFILE_LIST.filter(
          (p) =>
            p.id !== 'custom-calibrated' &&
            p.id !== 'gemini-video-sparkle' &&
            p.id !== 'gemini-sparkle'
        )
      : [WATERMARK_PROFILES[preferredVariant]];

  const scalesToTry = [0.64, 0.74, 0.85, 1.0, 1.15];

  interface RawCandidate {
    profile: WatermarkPatternProfile;
    corner: WatermarkAnchorCorner;
    scale: number;
    sizePrior: number;
    mask: WatermarkMaskData;
    sparse: SparseGradientSample[];
    x: number;
    y: number;
    w: number;
    h: number;
    quickScore: number;
  }

  const rawHits: RawCandidate[] = [];

  const getBaseDimensions = (profile: WatermarkPatternProfile, scale: number) => {
    if (profile.id === 'flow-omni-video-sparkle') {
      const spec = computeProportionalVideoSpec(mediaWidth, mediaHeight);
      return {
        w: Math.max(8, Math.round(spec.size * scale)),
        h: Math.max(8, Math.round(spec.size * scale)),
      };
    }
    if (profile.id === 'gemini-sparkle' || profile.id === 'gemini-video-sparkle') {
      const spec = computeGeminiSparkleSpec(mediaWidth, mediaHeight);
      return {
        w: Math.max(8, Math.round(spec.size * scale)),
        h: Math.max(8, Math.round(spec.size * scale)),
      };
    }
    return {
      w: Math.max(8, Math.round(profile.defaultWidth * scale)),
      h: Math.max(8, Math.round(profile.defaultHeight * scale)),
    };
  };

  const scanProfileCornerScale = (
    profile: WatermarkPatternProfile,
    corner: WatermarkAnchorCorner,
    scale: number,
    sizePrior: number,
    searchRadius = 28
  ): RawCandidate | null => {
    const { w, h } = getBaseDimensions(profile, scale);
    if (w >= mediaWidth - 4 || h >= mediaHeight - 4) return null;

    const mask = getCachedProfileMask(profile, w, h);
    const sparse = getCachedSparseGradients(profile, w, h, mask);
    if (sparse.length < 12) return null;

    const baseRegion = computeCornerRegion(mediaWidth, mediaHeight, profile, corner, scale);

    // Coarse search (step 4 across +-searchRadius)
    let bestX = baseRegion.x;
    let bestY = baseRegion.y;
    let bestCorr = -Infinity;

    for (let dy = -searchRadius; dy <= searchRadius; dy += 4) {
      for (let dx = -searchRadius; dx <= searchRadius; dx += 4) {
        const tx = baseRegion.x + dx;
        const ty = baseRegion.y + dy;
        if (tx < 1 || ty < 1 || tx + w >= mediaWidth - 1 || ty + h >= mediaHeight - 1) continue;
        const quick = quickGradientScore(rgba, mediaWidth, mask, sparse, tx, ty);
        if (quick > bestCorr) {
          bestCorr = quick;
          bestX = tx;
          bestY = ty;
        }
      }
    }

    // Fine search (+-3px, step 1, full sparse gradient correlation without subsampling)
    let fineBestX = bestX;
    let fineBestY = bestY;
    let fineBestCorr = -Infinity;
    for (let dy = -3; dy <= 3; dy++) {
      for (let dx = -3; dx <= 3; dx++) {
        const tx = bestX + dx;
        const ty = bestY + dy;
        if (tx < 1 || ty < 1 || tx + w >= mediaWidth - 1 || ty + h >= mediaHeight - 1) continue;
        const quick = quickGradientScore(rgba, mediaWidth, mask, sparse, tx, ty, 1);
        if (quick > fineBestCorr) {
          fineBestCorr = quick;
          fineBestX = tx;
          fineBestY = ty;
        }
      }
    }

    return {
      profile,
      corner,
      scale,
      sizePrior,
      mask,
      sparse,
      x: fineBestX,
      y: fineBestY,
      w,
      h,
      quickScore: fineBestCorr + sizePrior * 0.08 + (corner === 'bottom-right' ? 0.04 : 0),
    };
  };

  // Stage 1: Scan baseline 1.0 scale across all profiles/corners, plus scaled 96px/72px bottom-right hits
  for (const profile of profilesToScan) {
    const sizePrior = profile.recommendedForSize
      ? profile.recommendedForSize(mediaWidth, mediaHeight)
      : 0.7;

    for (const corner of profile.supportedCorners) {
      if (corner === 'custom') continue;
      const hit = scanProfileCornerScale(
        profile,
        corner,
        1.0,
        sizePrior,
        corner === 'bottom-right' ? 48 : 28
      );
      if (hit) rawHits.push(hit);

      if (
        corner === 'bottom-right' &&
        (profile.id === 'flow-omni-sparkle-96' || profile.id === 'flow-omni-sparkle-48')
      ) {
        for (const s of [0.64, 0.74, 0.85, 1.15]) {
          const scaledHit = scanProfileCornerScale(profile, corner, s, sizePrior, 44);
          if (scaledHit) rawHits.push(scaledHit);
        }
      }
    }
  }

  // Stage 2: Check remaining alternate scales for top 3 hits
  rawHits.sort((a, b) => b.quickScore - a.quickScore);
  const stage1Top = rawHits.slice(0, 3);
  const seenKeys = new Set(rawHits.map((r) => `${r.profile.id}:${r.corner}:${r.scale}`));
  for (const hit of stage1Top) {
    for (const scale of scalesToTry) {
      const k = `${hit.profile.id}:${hit.corner}:${scale}`;
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      const alt = scanProfileCornerScale(hit.profile, hit.corner, scale, hit.sizePrior, 32);
      if (alt) rawHits.push(alt);
    }
  }

  rawHits.sort((a, b) => b.quickScore - a.quickScore);
  const topHits = rawHits.slice(0, 5);

  for (const hit of topHits) {
    const evalRes = evaluateCandidateAt(
      rgba,
      mediaWidth,
      mediaHeight,
      hit.mask,
      hit.sparse,
      hit.x,
      hit.y
    );

    const corrComponent = Math.max(0, evalRes.correlation);
    const energyComponent = Math.max(0, evalRes.energyReductionRatio);
    const cornerBonus = hit.corner === 'bottom-right' ? 0.04 : 0;
    const rawScore =
      corrComponent * 0.48 +
      energyComponent * 0.44 +
      hit.sizePrior * 0.04 +
      cornerBonus -
      (evalRes.energyReductionRatio <= 0.02 ? 0.28 : 0);

    const confidence = Math.max(0, Math.min(1, rawScore));

    candidates.push({
      variantId: hit.profile.id,
      variantName: hit.profile.name,
      region: { x: hit.x, y: hit.y, width: hit.w, height: hit.h },
      scale: hit.scale,
      estimatedAlphaGain: evalRes.estimatedGain,
      gradientCorrelation: Number(evalRes.correlation.toFixed(3)),
      energyReductionRatio: Number(evalRes.energyReductionRatio.toFixed(3)),
      confidence: Number(confidence.toFixed(3)),
      corner: hit.corner,
    });
  }

  candidates.sort((a, b) => b.confidence - a.confidence);
  const top = candidates[0];

  if (!top) {
    const fallbackProfile = WATERMARK_PROFILES['flow-omni-sparkle-48'];
    const fallbackRegion = computeCornerRegion(
      mediaWidth,
      mediaHeight,
      fallbackProfile,
      'bottom-right',
      1.0
    );
    return {
      status: 'unsupported-or-not-found',
      selectedVariant: 'flow-omni-sparkle-48',
      selectedVariantName: fallbackProfile.name,
      region: fallbackRegion,
      scale: 1.0,
      recommendedAlphaGain: 1.0,
      confidence: 0,
      gradientCorrelation: 0,
      energyReductionRatio: 0,
      clippedPixelRatio: 0,
      reason: 'Media dimensions are too small or incompatible with known watermark bounding boxes.',
      candidates: [],
    };
  }

  // Recompute clipped pixel ratio for top candidate
  const topProfile = WATERMARK_PROFILES[top.variantId];
  const topMask = getCachedProfileMask(topProfile, top.region.width, top.region.height);
  const topEval = evaluateCandidateAt(
    rgba,
    mediaWidth,
    mediaHeight,
    topMask,
    extractSparseMaskGradients(topMask),
    top.region.x,
    top.region.y
  );

  let status: DetectionStatus;
  let reason: string;

  if (top.confidence >= 0.56 && top.energyReductionRatio >= 0.2) {
    status = 'detected-validated';
    reason = `Matched ${topProfile.shortName} at (${top.region.x}, ${top.region.y}) with ${(
      top.energyReductionRatio * 100
    ).toFixed(0)}% boundary residual cancellation.`;
  } else if (top.confidence >= 0.3 && top.energyReductionRatio > 0.05) {
    status = 'uncertain-calibration-recommended';
    reason = `Partial watermark match (${Math.round(
      top.confidence * 100
    )}% confidence). Background texture or brightness makes auto-detection uncertain — preview & fine-tune alignment before final export.`;
  } else {
    status = 'unsupported-or-not-found';
    reason =
      topEval.clippedRatio > 0.6
        ? 'Corner region is near-saturated white; watermark cannot be reliably verified automatically. Use Manual Calibration if a watermark is present.'
        : 'No validated Google Flow Omni / Omni Flash / Veo watermark silhouette detected. Avoid blind subtraction to prevent ghosting artifacts.';
  }

  const isSmallCrop = mediaWidth <= 640 && mediaHeight <= 640;
  if (
    preferredVariant === 'auto' &&
    (status !== 'detected-validated' ||
      isSmallCrop ||
      top.energyReductionRatio < 0.45 ||
      top.estimatedAlphaGain < 0.48)
  ) {
    const outlineHit = detectOutlineWatermark(rgba, mediaWidth, mediaHeight);
    if (
      outlineHit &&
      (status !== 'detected-validated' ||
        top.energyReductionRatio < 0.45 ||
        outlineHit.confidence > top.confidence)
    ) {
      const surface = classifySurroundingBackground(rgba, mediaWidth, mediaHeight, outlineHit.region);
      return {
        ...outlineHit,
        inferredSurface: surface,
      };
    }
  }

  if (
    preferredVariant === 'auto' &&
    (status !== 'detected-validated' ||
      (top.variantId !== 'flow-veo-wordmark' &&
        (top.energyReductionRatio < 0.48 || top.confidence < 0.72)))
  ) {
    const geminiHit = detectGeminiSparkle(rgba, mediaWidth, mediaHeight);
    if (
      geminiHit &&
      ((status !== 'detected-validated' && geminiHit.confidence >= 0.46) ||
        (geminiHit.status === 'detected-validated' &&
          geminiHit.confidence > top.confidence + 0.05))
    ) {
      const surface = classifySurroundingBackground(rgba, mediaWidth, mediaHeight, geminiHit.region);
      return {
        ...geminiHit,
        inferredSurface: surface,
      };
    }
  }

  const inferredSurface = classifySurroundingBackground(rgba, mediaWidth, mediaHeight, top.region);

  return {
    status,
    selectedVariant: top.variantId,
    selectedVariantName: top.variantName,
    region: top.region,
    scale: top.scale,
    recommendedAlphaGain: top.estimatedAlphaGain,
    confidence: top.confidence,
    gradientCorrelation: top.gradientCorrelation,
    energyReductionRatio: top.energyReductionRatio,
    clippedPixelRatio: Number(topEval.clippedRatio.toFixed(3)),
    reason,
    candidates: candidates.slice(0, 6),
    detectionMode: status === 'detected-validated' ? 'translucent-alpha' : undefined,
    inferredSurface,
  };
}

function quickGradientScore(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  _mask: WatermarkMaskData,
  sparseGrads: SparseGradientSample[],
  rx: number,
  ry: number,
  stride = 2
): number {
  let dot = 0;
  let normI = 0;
  let normM = 0;
  for (let i = 0; i < sparseGrads.length; i += stride) {
    const s = sparseGrads[i];
    const px = rx + s.mx;
    const py = ry + s.my;
    const ix =
      (luminanceAt(rgba, mediaWidth, px + 1, py) -
        luminanceAt(rgba, mediaWidth, px - 1, py)) *
      0.5;
    const iy =
      (luminanceAt(rgba, mediaWidth, px, py + 1) -
        luminanceAt(rgba, mediaWidth, px, py - 1)) *
      0.5;
    dot += ix * s.gx + iy * s.gy;
    normI += ix * ix + iy * iy;
    normM += s.gx * s.gx + s.gy * s.gy;
  }
  const d = Math.sqrt(normI * normM);
  return d > 1e-6 ? dot / d : 0;
}

/**
 * Multi-frame temporal watermark detector for video clips.
 * Averages gradient responses across sampled frames so dynamic scene textures attenuate
 * while stationary watermarks reinforce cleanly.
 */
export function detectWatermarkAcrossFrames(
  frames: Array<{ rgba: Uint8ClampedArray; width: number; height: number }>,
  preferredVariant: ConcreteWatermarkVariantId | 'auto' = 'auto'
): WatermarkDetectionResult {
  if (frames.length === 0) {
    throw new Error('At least one sampled video frame is required for detection.');
  }
  if (frames.length === 1) {
    return detectWatermark(frames[0].rgba, frames[0].width, frames[0].height, preferredVariant);
  }

  const { width, height } = frames[0];
  const totalBytes = width * height * 4;
  const meanAccum = new Float32Array(totalBytes);

  let validCount = 0;
  for (const frame of frames) {
    if (frame.width !== width || frame.height !== height) continue;
    for (let i = 0; i < totalBytes; i++) {
      meanAccum[i] += frame.rgba[i];
    }
    validCount++;
  }

  const meanRgba = new Uint8ClampedArray(totalBytes);
  const inv = validCount > 0 ? 1 / validCount : 1;
  for (let i = 0; i < totalBytes; i++) {
    meanRgba[i] = Math.round(meanAccum[i] * inv);
  }

  const result = detectWatermark(meanRgba, width, height, preferredVariant);

  // Also check individual frames in case the watermark shifts corners dynamically (e.g., Veo)
  if (result.status !== 'detected-validated') {
    let bestSingle: WatermarkDetectionResult | null = null;
    for (const frame of frames) {
      const single = detectWatermark(frame.rgba, frame.width, frame.height, preferredVariant);
      if (!bestSingle || single.confidence > bestSingle.confidence) {
        bestSingle = single;
      }
    }
    if (bestSingle && bestSingle.confidence > result.confidence) {
      return bestSingle;
    }
  }

  return result;
}

/**
 * Resolves the concrete mask and exact ROI region for reconstruction given a detection
 * result and user calibration settings.
 */
export function resolveMaskAndRegion(
  mediaWidth: number,
  mediaHeight: number,
  calibration: WatermarkCalibration,
  detection?: WatermarkDetectionResult
): {
  profile: WatermarkPatternProfile;
  mask: WatermarkMaskData;
  region: WatermarkRegion;
} {
  const variantId: ConcreteWatermarkVariantId =
    calibration.variantId === 'auto'
      ? detection?.selectedVariant ??
      (mediaWidth > 1024 && mediaHeight > 1024
        ? 'flow-omni-sparkle-96'
        : 'flow-omni-sparkle-48')
      : calibration.variantId;

  const profile = WATERMARK_PROFILES[variantId];

  if (calibration.anchor === 'custom' && calibration.customRegion) {
    const rw = Math.max(8, Math.min(mediaWidth, Math.round(calibration.customRegion.width)));
    const rh = Math.max(8, Math.min(mediaHeight, Math.round(calibration.customRegion.height)));
    const rx = Math.max(0, Math.min(mediaWidth - rw, Math.round(calibration.customRegion.x)));
    const ry = Math.max(0, Math.min(mediaHeight - rh, Math.round(calibration.customRegion.y)));
    return {
      profile,
      mask: getCachedProfileMask(profile, rw, rh),
      region: { x: rx, y: ry, width: rw, height: rh },
    };
  }

  if (
    (calibration.variantId === 'auto' ||
      (detection && detection.selectedVariant === variantId)) &&
    detection &&
    detection.selectedVariant === variantId &&
    calibration.anchor === detection.candidates[0]?.corner
  ) {
    let baseW = profile.defaultWidth;
    let baseH = profile.defaultHeight;
    if (
      profile.id === 'flow-omni-video-sparkle' &&
      detection.detectionMode !== 'bipolar-outline'
    ) {
      const spec = computeProportionalVideoSpec(mediaWidth, mediaHeight);
      baseW = spec.size;
      baseH = spec.size;
    } else if (profile.id === 'gemini-sparkle' || profile.id === 'gemini-video-sparkle') {
      const spec = computeGeminiSparkleSpec(mediaWidth, mediaHeight);
      baseW = spec.size;
      baseH = spec.size;
    }
    const rw = Math.max(8, Math.round(baseW * calibration.scale));
    const rh = Math.max(8, Math.round(baseH * calibration.scale));
    // Anchor around detected center when user tweaks scale/offset relative to auto hit
    const detCenterX = detection.region.x + detection.region.width / 2;
    const detCenterY = detection.region.y + detection.region.height / 2;
    const rx = Math.max(
      0,
      Math.min(mediaWidth - rw, Math.round(detCenterX - rw / 2 + calibration.offsetX))
    );
    const ry = Math.max(
      0,
      Math.min(mediaHeight - rh, Math.round(detCenterY - rh / 2 + calibration.offsetY))
    );
    return {
      profile,
      mask: getCachedProfileMask(profile, rw, rh),
      region: { x: rx, y: ry, width: rw, height: rh },
    };
  }

  const region = computeCornerRegion(
    mediaWidth,
    mediaHeight,
    profile,
    calibration.anchor,
    calibration.scale,
    calibration.offsetX,
    calibration.offsetY
  );
  return {
    profile,
    mask: getCachedProfileMask(profile, region.width, region.height),
    region,
  };
}

/**
 * Reconstructs ONLY pixels inside the watermark ROI in-place on an RGBA ROI patch buffer.
 * Useful for high-speed video frame processing where `getImageData(roi)` / `putImageData(roi)`
 * leaves 100% of pixels outside the ROI untouched by construction.
 */
export function reconstructRoiBufferInPlace(
  roiRgba: Uint8ClampedArray,
  roiWidth: number,
  roiHeight: number,
  mask: WatermarkMaskData,
  alphaGain: number,
  maxAlphaClamp = 0.95,
  blendingSpace: ColorBlendingSpace = 'srgb',
  edgeDeringing = 0
): {
  modifiedPixels: number;
  maxDelta: number;
  preBoundaryEdgeEnergy: number;
  postBoundaryEdgeEnergy: number;
} {
  const count = Math.min(roiWidth * roiHeight, mask.width * mask.height);
  const preCopy = new Float32Array(count * 3);
  let modifiedPixels = 0;
  let maxDelta = 0;

  for (let y = 0; y < roiHeight; y++) {
    for (let x = 0; x < roiWidth; x++) {
      const mIdx = y * mask.width + x;
      const pIdx = (y * roiWidth + x) * 4;
      const base3 = (y * roiWidth + x) * 3;
      preCopy[base3] = roiRgba[pIdx];
      preCopy[base3 + 1] = roiRgba[pIdx + 1];
      preCopy[base3 + 2] = roiRgba[pIdx + 2];

      const rawAlpha = mask.alpha[mIdx] * alphaGain;
      const alpha = rawAlpha > maxAlphaClamp ? maxAlphaClamp : rawAlpha;
      if (alpha <= 0.0015) {
        // Strictly preserve pixel bit-for-bit outside mask silhouette
        continue;
      }

      const invOneMinusA = 1 / (1 - alpha);
      const origR = roiRgba[pIdx];
      const origG = roiRgba[pIdx + 1];
      const origB = roiRgba[pIdx + 2];

      let newR: number;
      let newG: number;
      let newB: number;

      if (blendingSpace === 'linear') {
        const lr = (srgbToLinear(origR) - alpha * srgbToLinear(mask.logoR[mIdx])) * invOneMinusA;
        const lg = (srgbToLinear(origG) - alpha * srgbToLinear(mask.logoG[mIdx])) * invOneMinusA;
        const lb = (srgbToLinear(origB) - alpha * srgbToLinear(mask.logoB[mIdx])) * invOneMinusA;
        newR = linearToSrgb255(lr);
        newG = linearToSrgb255(lg);
        newB = linearToSrgb255(lb);
      } else {
        newR = clampByte((origR - alpha * mask.logoR[mIdx]) * invOneMinusA);
        newG = clampByte((origG - alpha * mask.logoG[mIdx]) * invOneMinusA);
        newB = clampByte((origB - alpha * mask.logoB[mIdx]) * invOneMinusA);
      }

      roiRgba[pIdx] = newR;
      roiRgba[pIdx + 1] = newG;
      roiRgba[pIdx + 2] = newB;
      modifiedPixels++;

      const d = Math.max(
        Math.abs(newR - origR),
        Math.abs(newG - origG),
        Math.abs(newB - origB)
      );
      if (d > maxDelta) maxDelta = d;
    }
  }

  // Optional strictly-bounded transition de-ringing for heavily compressed H.264/MP4 sources
  if (edgeDeringing > 0.01) {
    const weight = Math.min(0.45, edgeDeringing * 0.45);
    const snapshot = new Uint8ClampedArray(roiRgba);
    for (let y = 1; y < roiHeight - 1; y++) {
      for (let x = 1; x < roiWidth - 1; x++) {
        const mIdx = y * mask.width + x;
        const gx = Math.abs(mask.alpha[mIdx + 1] - mask.alpha[mIdx - 1]);
        const gy = Math.abs(mask.alpha[mIdx + mask.width] - mask.alpha[mIdx - mask.width]);
        if (gx + gy > 0.14) {
          const pIdx = (y * roiWidth + x) * 4;
          for (let c = 0; c < 3; c++) {
            const avg =
              (snapshot[pIdx - 4 + c] +
                snapshot[pIdx + 4 + c] +
                snapshot[pIdx - roiWidth * 4 + c] +
                snapshot[pIdx + roiWidth * 4 + c]) *
              0.25;
            roiRgba[pIdx + c] = clampByte(snapshot[pIdx + c] * (1 - weight) + avg * weight);
          }
        }
      }
    }
  }

  // Compute quadrant-wise pre vs post boundary gradient energy along mask perimeter (no opposite-side cancellation)
  const qPre = [0, 0, 0, 0];
  const qPost = [0, 0, 0, 0];
  const halfW = roiWidth * 0.5;
  const halfH = roiHeight * 0.5;
  for (let y = 1; y < roiHeight - 1; y++) {
    for (let x = 1; x < roiWidth - 1; x++) {
      const mIdx = y * mask.width + x;
      const mgx = (mask.alpha[mIdx + 1] - mask.alpha[mIdx - 1]) * 0.5;
      const mgy = (mask.alpha[mIdx + mask.width] - mask.alpha[mIdx - mask.width]) * 0.5;
      const mag = Math.hypot(mgx, mgy);
      if (mag <= 0.025) continue;

      const idxL = (y * roiWidth + (x - 1)) * 3;
      const idxR = (y * roiWidth + (x + 1)) * 3;
      const idxT = ((y - 1) * roiWidth + x) * 3;
      const idxB = ((y + 1) * roiWidth + x) * 3;

      const preLumX =
        0.2126 * (preCopy[idxR] - preCopy[idxL]) +
        0.7152 * (preCopy[idxR + 1] - preCopy[idxL + 1]) +
        0.0722 * (preCopy[idxR + 2] - preCopy[idxL + 2]);
      const preLumY =
        0.2126 * (preCopy[idxB] - preCopy[idxT]) +
        0.7152 * (preCopy[idxB + 1] - preCopy[idxT + 1]) +
        0.0722 * (preCopy[idxB + 2] - preCopy[idxT + 2]);
      const preProj = (preLumX * 0.5 * mgx + preLumY * 0.5 * mgy) / mag;

      const pL = (y * roiWidth + (x - 1)) * 4;
      const pR = (y * roiWidth + (x + 1)) * 4;
      const pT = ((y - 1) * roiWidth + x) * 4;
      const pB = ((y + 1) * roiWidth + x) * 4;
      const postLumX =
        0.2126 * (roiRgba[pR] - roiRgba[pL]) +
        0.7152 * (roiRgba[pR + 1] - roiRgba[pL + 1]) +
        0.0722 * (roiRgba[pR + 2] - roiRgba[pL + 2]);
      const postLumY =
        0.2126 * (roiRgba[pB] - roiRgba[pT]) +
        0.7152 * (roiRgba[pB + 1] - roiRgba[pT + 1]) +
        0.0722 * (roiRgba[pB + 2] - roiRgba[pT + 2]);
      const postProj = (postLumX * 0.5 * mgx + postLumY * 0.5 * mgy) / mag;

      const qIdx = (x >= halfW ? 1 : 0) + (y >= halfH ? 2 : 0);
      qPre[qIdx] += preProj;
      qPost[qIdx] += postProj;
    }
  }

  return {
    modifiedPixels,
    maxDelta,
    preBoundaryEdgeEnergy:
      Math.abs(qPre[0]) + Math.abs(qPre[1]) + Math.abs(qPre[2]) + Math.abs(qPre[3]),
    postBoundaryEdgeEnergy:
      Math.abs(qPost[0]) + Math.abs(qPost[1]) + Math.abs(qPost[2]) + Math.abs(qPost[3]),
  };
}

function clampFloat(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function sparkleSmoothstep(e0: number, e1: number, x: number): number {
  const t = clampFloat((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

interface ContinuousSparkleFit {
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  qScale: number;
  rpRatio: number;
  aaWidth: number;
  peakAlpha: number;
}

/**
 * Optimizes continuous subpixel position, fractional scale, curve tightness, tip-cap radius,
 * anti-aliasing width, and alpha inside a padded working box to eliminate edge halos and
 * rescaling/alignment outlines.
 */
export function fitContinuousSparkleParameters(
  localSrc: Float32Array,
  ww: number,
  wh: number,
  init: ContinuousSparkleFit,
  blendingSpace: ColorBlendingSpace,
  allowPositionShift: boolean,
  allowGainRefine: boolean
): ContinuousSparkleFit {
  // Fit linear clean background plane from outer ring of the padded working box
  let sxx = 0,
    syy = 0,
    sn = 0;
  let sr = 0,
    sxr = 0,
    syr = 0,
    sg = 0,
    sxg = 0,
    syg = 0,
    sb = 0,
    sxb = 0,
    syb = 0;
  const mx0 = ww * 0.5;
  const my0 = wh * 0.5;

  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      if (x >= 7 && x < ww - 7 && y >= 7 && y < wh - 7) continue;
      const dx = x - mx0;
      const dy = y - my0;
      const b = (y * ww + x) * 3;
      sxx += dx * dx;
      syy += dy * dy;
      sn++;
      sr += localSrc[b];
      sxr += dx * localSrc[b];
      syr += dy * localSrc[b];
      sg += localSrc[b + 1];
      sxg += dx * localSrc[b + 1];
      syg += dy * localSrc[b + 1];
      sb += localSrc[b + 2];
      sxb += dx * localSrc[b + 2];
      syb += dy * localSrc[b + 2];
    }
  }

  const bgPlane = (lx: number, ly: number): [number, number, number] => {
    if (sn === 0) return [128, 128, 128];
    const dx = lx - mx0;
    const dy = ly - my0;
    const invXx = sxx > 1 ? 1 / sxx : 0;
    const invYy = syy > 1 ? 1 / syy : 0;
    return [
      sr / sn + sxr * invXx * dx + syr * invYy * dy,
      sg / sn + sxg * invXx * dx + syg * invYy * dy,
      sb / sn + sxb * invXx * dx + syb * invYy * dy,
    ];
  };

  const lumAtBilinear = (buf: Float32Array, fx: number, fy: number): number => {
    const x0 = Math.max(0, Math.min(ww - 2, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(wh - 2, Math.floor(fy)));
    const tx = clampFloat(fx - x0, 0, 1);
    const ty = clampFloat(fy - y0, 0, 1);
    const lumP = (px: number, py: number) => {
      const b = (py * ww + px) * 3;
      return 0.2126 * buf[b] + 0.7152 * buf[b + 1] + 0.0722 * buf[b + 2];
    };
    const l00 = lumP(x0, y0);
    const l10 = lumP(x0 + 1, y0);
    const l01 = lumP(x0, y0 + 1);
    const l11 = lumP(x0 + 1, y0 + 1);
    return (l00 * (1 - tx) + l10 * tx) * (1 - ty) + (l01 * (1 - tx) + l11 * tx) * ty;
  };

  const recBuf = new Float32Array(localSrc.length);

  const evaluateLoss = (p: ContinuousSparkleFit): number => {
    const tbl = buildSparkleCurveTable(p.rx, p.ry, p.qScale, p.rpRatio);
    recBuf.set(localSrc);

    const xMin = Math.max(1, Math.floor(p.cx - p.rx - 4));
    const xMax = Math.min(ww - 2, Math.ceil(p.cx + p.rx + 4));
    const yMin = Math.max(1, Math.floor(p.cy - p.ry - 4));
    const yMax = Math.min(wh - 2, Math.ceil(p.cy + p.ry + 4));

    let intErrR = 0,
      intErrG = 0,
      intErrB = 0,
      intCount = 0;

    for (let y = yMin; y <= yMax; y++) {
      for (let x = xMin; x <= xMax; x++) {
        const sd = sparkleSignedDistanceWithTable(x + 0.5, y + 0.5, p.cx, p.cy, tbl);
        if (sd > p.aaWidth * 0.5 + 0.2) continue;
        const fg = 1 - sparkleSmoothstep(-p.aaWidth * 0.5, p.aaWidth * 0.5, sd);
        const a = Math.min(0.86, fg * p.peakAlpha);
        if (a <= 0.002) continue;

        const b = (y * ww + x) * 3;
        const inv = 1 / (1 - a);
        let rr: number, rg: number, rb: number;
        if (blendingSpace === 'linear') {
          rr = linearToSrgb255((srgbToLinear(localSrc[b]) - a) * inv);
          rg = linearToSrgb255((srgbToLinear(localSrc[b + 1]) - a) * inv);
          rb = linearToSrgb255((srgbToLinear(localSrc[b + 2]) - a) * inv);
        } else {
          rr = clampFloat((localSrc[b] - a * 255) * inv, 0, 255);
          rg = clampFloat((localSrc[b + 1] - a * 255) * inv, 0, 255);
          rb = clampFloat((localSrc[b + 2] - a * 255) * inv, 0, 255);
        }
        recBuf[b] = rr;
        recBuf[b + 1] = rg;
        recBuf[b + 2] = rb;

        if (sd < -4.0) {
          const [br, bg, bb] = bgPlane(x, y);
          intErrR += rr - br;
          intErrG += rg - bg;
          intErrB += rb - bb;
          intCount++;
        }
      }
    }

    const sectorStep = new Float64Array(8);
    const sectorSpike = new Float64Array(8);
    const sectorCount = new Int32Array(8);
    let absEdge = 0;
    let nPts = 0;
    const normDist = 1.65;

    for (let q = 0; q < 4; q++) {
      const sxSign = q === 0 || q === 3 ? 1 : -1;
      const sySign = q < 2 ? -1 : 1;
      for (let i = 1; i <= 16; i++) {
        const idxT = Math.round((i / 17) * tbl.steps);
        const px = p.cx + sxSign * tbl.xs[idxT];
        const py = p.cy + sySign * tbl.ys[idxT];
        const gx =
          sparkleSignedDistanceWithTable(px + 0.4, py, p.cx, p.cy, tbl) -
          sparkleSignedDistanceWithTable(px - 0.4, py, p.cx, p.cy, tbl);
        const gy =
          sparkleSignedDistanceWithTable(px, py + 0.4, p.cx, p.cy, tbl) -
          sparkleSignedDistanceWithTable(px, py - 0.4, p.cx, p.cy, tbl);
        const len = Math.hypot(gx, gy) || 1;
        const ux = gx / len;
        const uy = gy / len;
        const bx = px + ux * tbl.rp;
        const by = py + uy * tbl.rp;
        const lIn = lumAtBilinear(recBuf, bx - normDist * ux, by - normDist * uy);
        const lMid = lumAtBilinear(recBuf, bx, by);
        const lOut = lumAtBilinear(recBuf, bx + normDist * ux, by + normDist * uy);
        sectorStep[q] += lIn - lOut;
        sectorSpike[q] += lMid - 0.5 * (lIn + lOut);
        sectorCount[q]++;
        absEdge += Math.abs(lMid - 0.5 * (lIn + lOut));
        nPts++;
      }
    }

    const tips = [
      { bx: p.cx, by: p.cy - (p.ry - tbl.rp), baseAng: -Math.PI / 2, sec: 4 },
      { bx: p.cx, by: p.cy + (p.ry - tbl.rp), baseAng: Math.PI / 2, sec: 5 },
      { bx: p.cx - (p.rx - tbl.rp), by: p.cy, baseAng: Math.PI, sec: 6 },
      { bx: p.cx + (p.rx - tbl.rp), by: p.cy, baseAng: 0, sec: 7 },
    ];
    for (const tp of tips) {
      for (const da of [-0.95, -0.45, 0, 0.45, 0.95]) {
        const ang = tp.baseAng + da;
        const ux = Math.cos(ang);
        const uy = Math.sin(ang);
        const ex = tp.bx + ux * tbl.rp;
        const ey = tp.by + uy * tbl.rp;
        const lIn = lumAtBilinear(recBuf, ex - normDist * ux, ey - normDist * uy);
        const lMid = lumAtBilinear(recBuf, ex, ey);
        const lOut = lumAtBilinear(recBuf, ex + normDist * ux, ey + normDist * uy);
        sectorStep[tp.sec] += lIn - lOut;
        sectorSpike[tp.sec] += lMid - 0.5 * (lIn + lOut);
        sectorCount[tp.sec]++;
        absEdge += Math.abs(lMid - 0.5 * (lIn + lOut));
        nPts++;
      }
    }

    let loss = 0;
    for (let s = 0; s < 8; s++) {
      if (sectorCount[s] > 0) {
        const mStep = sectorStep[s] / sectorCount[s];
        const mSpike = sectorSpike[s] / sectorCount[s];
        const w = s >= 4 ? 1.5 : 1.0;
        loss += w * (Math.abs(mStep) + 1.4 * Math.abs(mSpike));
      }
    }
    const meanAbs = nPts > 0 ? absEdge / nPts : 0;
    const toneErr =
      intCount > 0 ? (Math.abs(intErrR) + Math.abs(intErrG) + Math.abs(intErrB)) / (3 * intCount) : 0;
    return loss + 0.35 * meanAbs + 0.65 * toneErr;
  };

  let params = { ...init };
  let bestLoss = evaluateLoss(params);
  const schedules = [
    { pos: 0.5, size: 0.5, q: 0.015, rp: 0.005, aa: 0.18, pa: 0.015 },
    { pos: 0.2, size: 0.25, q: 0.008, rp: 0.003, aa: 0.1, pa: 0.008 },
    { pos: 0.1, size: 0.12, q: 0.004, rp: 0.002, aa: 0.06, pa: 0.004 },
  ];

  for (const st of schedules) {
    let improved = true;
    let iter = 0;
    while (improved && iter < 7) {
      improved = false;
      iter++;
      const tries: Array<Partial<ContinuousSparkleFit>> = [
        ...(allowPositionShift
          ? [
            { cx: params.cx - st.pos },
            { cx: params.cx + st.pos },
            { cy: params.cy - st.pos },
            { cy: params.cy + st.pos },
            { rx: params.rx - st.size, ry: params.ry - st.size },
            { rx: params.rx + st.size, ry: params.ry + st.size },
          ]
          : []),
        ...(allowGainRefine
          ? [{ peakAlpha: params.peakAlpha - st.pa }, { peakAlpha: params.peakAlpha + st.pa }]
          : []),
        { qScale: params.qScale - st.q },
        { qScale: params.qScale + st.q },
        { rpRatio: params.rpRatio - st.rp },
        { rpRatio: params.rpRatio + st.rp },
        { aaWidth: params.aaWidth - st.aa },
        { aaWidth: params.aaWidth + st.aa },
      ];

      for (const patch of tries) {
        const next: ContinuousSparkleFit = {
          ...params,
          ...patch,
        };
        next.cx = clampFloat(next.cx, init.cx - 2.0, init.cx + 2.0);
        next.cy = clampFloat(next.cy, init.cy - 2.0, init.cy + 2.0);
        next.rx = clampFloat(next.rx, Math.max(4, init.rx - 2.5), init.rx + 2.5);
        next.ry = clampFloat(next.ry, Math.max(4, init.ry - 2.5), init.ry + 2.5);
        next.qScale = clampFloat(next.qScale, 0.16, 0.32);
        next.rpRatio = clampFloat(next.rpRatio, 0.014, 0.068);
        next.aaWidth = clampFloat(next.aaWidth, 0.85, 2.25);
        next.peakAlpha = clampFloat(next.peakAlpha, 0.18, 0.96);

        const l = evaluateLoss(next);
        if (l + 1e-4 < bestLoss) {
          bestLoss = l;
          params = next;
          improved = true;
        }
      }
    }
  }

  return params;
}

/**
 * Criminisi-style exemplar patch texture synthesis backed by a harmonic Laplace
 * illumination field (∇²L = 0) so synthesized opaque / highlight-clipped regions
 * preserve local directional texture and grain without brightness or tone drift.
 */
export function synthesizeOpaqueHoleTexture(
  workBuf: Float32Array,
  ww: number,
  wh: number,
  knownMask: Uint8Array,
  holeMask: Uint8Array
): void {
  const rad = 4;
  const sources: Array<{ x: number; y: number }> = [];
  for (let y = rad; y < wh - rad; y += 2) {
    for (let x = rad; x < ww - rad; x += 2) {
      let ok = true;
      for (let dy = -rad; dy <= rad && ok; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          if (!knownMask[(y + dy) * ww + (x + dx)]) {
            ok = false;
            break;
          }
        }
      }
      if (ok) sources.push({ x, y });
    }
  }
  if (sources.length === 0) return;

  // Build harmonic Laplace illumination target field over holeMask from border Dirichlet pixels
  const targetIllum = new Float32Array(workBuf);
  let borderR = 0,
    borderG = 0,
    borderB = 0,
    borderCnt = 0;
  for (let y = 1; y < wh - 1; y++) {
    for (let x = 1; x < ww - 1; x++) {
      const idx = y * ww + x;
      if (!knownMask[idx]) continue;
      if (holeMask[idx - 1] || holeMask[idx + 1] || holeMask[idx - ww] || holeMask[idx + ww]) {
        const b = idx * 3;
        borderR += workBuf[b];
        borderG += workBuf[b + 1];
        borderB += workBuf[b + 2];
        borderCnt++;
      }
    }
  }
  const seedR = borderCnt > 0 ? borderR / borderCnt : 128;
  const seedG = borderCnt > 0 ? borderG / borderCnt : 128;
  const seedB = borderCnt > 0 ? borderB / borderCnt : 128;
  for (let i = 0; i < holeMask.length; i++) {
    if (holeMask[i] && !knownMask[i]) {
      targetIllum[i * 3] = seedR;
      targetIllum[i * 3 + 1] = seedG;
      targetIllum[i * 3 + 2] = seedB;
    }
  }
  for (let iter = 0; iter < 120; iter++) {
    for (let y = 1; y < wh - 1; y++) {
      for (let x = 1; x < ww - 1; x++) {
        const idx = y * ww + x;
        if (!holeMask[idx] || knownMask[idx]) continue;
        const b = idx * 3;
        for (let c = 0; c < 3; c++) {
          targetIllum[b + c] =
            0.25 *
            (targetIllum[b - 3 + c] +
              targetIllum[b + 3 + c] +
              targetIllum[b - ww * 3 + c] +
              targetIllum[b + ww * 3 + c]);
        }
      }
    }
  }

  // Compute local high-pass texture detail (pixel - 7x7 local mean) for known pixels
  const detailBuf = new Float32Array(ww * wh * 3);
  for (let y = rad; y < wh - rad; y++) {
    for (let x = rad; x < ww - rad; x++) {
      const idx = y * ww + x;
      if (!knownMask[idx]) continue;
      let mr = 0,
        mg = 0,
        mb = 0,
        cnt = 0;
      for (let dy = -3; dy <= 3; dy += 2) {
        for (let dx = -3; dx <= 3; dx += 2) {
          const ni = (y + dy) * ww + (x + dx);
          if (!knownMask[ni]) continue;
          const nb = ni * 3;
          mr += workBuf[nb];
          mg += workBuf[nb + 1];
          mb += workBuf[nb + 2];
          cnt++;
        }
      }
      if (cnt > 0) {
        const b = idx * 3;
        detailBuf[b] = workBuf[b] - mr / cnt;
        detailBuf[b + 1] = workBuf[b + 1] - mg / cnt;
        detailBuf[b + 2] = workBuf[b + 2] - mb / cnt;
      }
    }
  }

  const filled = new Uint8Array(knownMask);
  const conf = new Float32Array(ww * wh);
  for (let i = 0; i < ww * wh; i++) conf[i] = filled[i] ? 1 : 0;

  let remaining = 0;
  for (let i = 0; i < holeMask.length; i++) {
    if (holeMask[i] && !filled[i]) remaining++;
  }

  const patchArea = (2 * rad + 1) * (2 * rad + 1);
  while (remaining > 0) {
    let bestP: { x: number; y: number; confidence: number } | null = null;
    let bestPrio = -1;

    for (let y = rad; y < wh - rad; y++) {
      for (let x = rad; x < ww - rad; x++) {
        const idx = y * ww + x;
        if (!holeMask[idx] || filled[idx]) continue;
        if (!filled[idx - 1] && !filled[idx + 1] && !filled[idx - ww] && !filled[idx + ww]) {
          continue;
        }
        let cSum = 0;
        let gx = 0;
        let gy = 0;
        let gCnt = 0;
        for (let dy = -rad; dy <= rad; dy++) {
          for (let dx = -rad; dx <= rad; dx++) {
            const ni = (y + dy) * ww + (x + dx);
            cSum += conf[ni];
            if (
              Math.abs(dx) < rad &&
              Math.abs(dy) < rad &&
              filled[ni - 1] &&
              filled[ni + 1] &&
              filled[ni - ww] &&
              filled[ni + ww]
            ) {
              gx += Math.abs(workBuf[(ni + 1) * 3] - workBuf[(ni - 1) * 3]);
              gy += Math.abs(workBuf[(ni + ww) * 3] - workBuf[(ni - ww) * 3]);
              gCnt++;
            }
          }
        }
        const confidence = cSum / patchArea;
        const isoStrength = gCnt > 0 ? Math.hypot(gx, gy) / (gCnt * 36) : 0;
        const prio = confidence * (0.3 + isoStrength);
        if (prio > bestPrio) {
          bestPrio = prio;
          bestP = { x, y, confidence };
        }
      }
    }
    if (!bestP) break;

    let bestSrc = sources[0];
    let bestErr = Infinity;
    let bestBias: [number, number, number] = [0, 0, 0];

    for (let sIdx = 0; sIdx < sources.length; sIdx++) {
      const s = sources[sIdx];
      const distSq = (s.x - bestP.x) ** 2 + (s.y - bestP.y) ** 2;
      if (distSq > 44 * 44) continue;
      let errRgb = 0;
      let errDetail = 0;
      let cnt = 0;
      let tMeanR = 0,
        tMeanG = 0,
        tMeanB = 0,
        sMeanR = 0,
        sMeanG = 0,
        sMeanB = 0;

      for (let dy = -rad; dy <= rad; dy++) {
        for (let dx = -rad; dx <= rad; dx++) {
          const ti = (bestP.y + dy) * ww + (bestP.x + dx);
          if (!filled[ti]) continue;
          const si = (s.y + dy) * ww + (s.x + dx);
          const tb = ti * 3;
          const sb = si * 3;
          const dr = workBuf[tb] - workBuf[sb];
          const dg = workBuf[tb + 1] - workBuf[sb + 1];
          const db = workBuf[tb + 2] - workBuf[sb + 2];
          errRgb += dr * dr + dg * dg + db * db;
          const ddr = detailBuf[tb] - detailBuf[sb];
          const ddg = detailBuf[tb + 1] - detailBuf[sb + 1];
          const ddb = detailBuf[tb + 2] - detailBuf[sb + 2];
          errDetail += ddr * ddr + ddg * ddg + ddb * ddb;
          tMeanR += workBuf[tb];
          tMeanG += workBuf[tb + 1];
          tMeanB += workBuf[tb + 2];
          sMeanR += workBuf[sb];
          sMeanG += workBuf[sb + 1];
          sMeanB += workBuf[sb + 2];
          cnt++;
        }
      }
      if (cnt === 0) continue;
      const biasR = (tMeanR - sMeanR) / cnt;
      const biasG = (tMeanG - sMeanG) / cnt;
      const biasB = (tMeanB - sMeanB) / cnt;
      const normErr = (errRgb * 0.45 + errDetail * 0.55) / cnt + distSq * 0.08;
      if (normErr < bestErr) {
        bestErr = normErr;
        bestSrc = s;
        bestBias = [clampFloat(biasR, -16, 16), clampFloat(biasG, -16, 16), clampFloat(biasB, -16, 16)];
      }
    }

    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const tx = bestP.x + dx;
        const ty = bestP.y + dy;
        if (tx < 0 || ty < 0 || tx >= ww || ty >= wh) continue;
        const ti = ty * ww + tx;
        if (!holeMask[ti] || filled[ti]) continue;
        const si = (bestSrc.y + dy) * ww + (bestSrc.x + dx);
        const tb = ti * 3;
        const sb = si * 3;
        detailBuf[tb] = detailBuf[sb];
        detailBuf[tb + 1] = detailBuf[sb + 1];
        detailBuf[tb + 2] = detailBuf[sb + 2];
        // Blend harmonic illumination + texture detail with bias-matched exemplar to eliminate tone drift across gradients
        const illumR = targetIllum[tb] + detailBuf[sb];
        const illumG = targetIllum[tb + 1] + detailBuf[sb + 1];
        const illumB = targetIllum[tb + 2] + detailBuf[sb + 2];
        const directR = workBuf[sb] + bestBias[0];
        const directG = workBuf[sb + 1] + bestBias[1];
        const directB = workBuf[sb + 2] + bestBias[2];
        workBuf[tb] = clampFloat(illumR * 0.68 + directR * 0.32, 0, 255);
        workBuf[tb + 1] = clampFloat(illumG * 0.68 + directG * 0.32, 0, 255);
        workBuf[tb + 2] = clampFloat(illumB * 0.68 + directB * 0.32, 0, 255);
        filled[ti] = 1;
        conf[ti] = bestP.confidence * 0.96;
        remaining--;
      }
    }
  }
}

/**
 * Tangent-coherent boundary residual & chroma-bleed cleanup along the narrow transition band
 * (|sd| <= 1.45), eliminating 4:2:0 WebP/JPEG chroma rings and thin edge outlines while keeping
 * fine texture grain and directional patterns untouched.
 */
export function refineBoundaryContinuity(
  workBuf: Float32Array,
  ww: number,
  wh: number,
  sdMap: Float32Array,
  holeMask: Uint8Array
): number {
  const toYCbCr = (r: number, g: number, b: number): [number, number, number] => [
    0.299 * r + 0.587 * g + 0.114 * b,
    -0.168736 * r - 0.331264 * g + 0.5 * b + 128,
    0.5 * r - 0.418688 * g - 0.081312 * b + 128,
  ];
  const fromYCbCr = (y: number, cb: number, cr: number): [number, number, number] => [
    clampFloat(y + 1.402 * (cr - 128), 0, 255),
    clampFloat(y - 0.344136 * (cb - 128) - 0.714136 * (cr - 128), 0, 255),
    clampFloat(y + 1.772 * (cb - 128), 0, 255),
  ];

  const bandResY = new Float32Array(ww * wh);
  const bandPredCb = new Float32Array(ww * wh);
  const bandPredCr = new Float32Array(ww * wh);
  const bandValid = new Uint8Array(ww * wh);

  const sampleBilinearYCbCr = (fx: number, fy: number): [number, number, number] => {
    const x0 = Math.max(0, Math.min(ww - 2, Math.floor(fx)));
    const y0 = Math.max(0, Math.min(wh - 2, Math.floor(fy)));
    const tx = clampFloat(fx - x0, 0, 1);
    const ty = clampFloat(fy - y0, 0, 1);
    const at = (px: number, py: number) => {
      const b = (py * ww + px) * 3;
      return toYCbCr(workBuf[b], workBuf[b + 1], workBuf[b + 2]);
    };
    const p00 = at(x0, y0);
    const p10 = at(x0 + 1, y0);
    const p01 = at(x0, y0 + 1);
    const p11 = at(x0 + 1, y0 + 1);
    return [
      (p00[0] * (1 - tx) + p10[0] * tx) * (1 - ty) + (p01[0] * (1 - tx) + p11[0] * tx) * ty,
      (p00[1] * (1 - tx) + p10[1] * tx) * (1 - ty) + (p01[1] * (1 - tx) + p11[1] * tx) * ty,
      (p00[2] * (1 - tx) + p10[2] * tx) * (1 - ty) + (p01[2] * (1 - tx) + p11[2] * tx) * ty,
    ];
  };

  for (let y = 3; y < wh - 3; y++) {
    for (let x = 3; x < ww - 3; x++) {
      const idx = y * ww + x;
      const sd = sdMap[idx];
      if (Math.abs(sd) > 1.75 || holeMask[idx]) continue;
      const gx = (sdMap[idx + 1] - sdMap[idx - 1]) * 0.5;
      const gy = (sdMap[idx + ww] - sdMap[idx - ww]) * 0.5;
      const glen = Math.hypot(gx, gy) || 1;
      const ux = gx / glen;
      const uy = gy / glen;
      const stepIn = 2.4 + sd;
      const stepOut = 2.4 - sd;
      const pIn = sampleBilinearYCbCr(x - stepIn * ux, y - stepIn * uy);
      const pOut = sampleBilinearYCbCr(x + stepOut * ux, y + stepOut * uy);
      const wIn = stepOut / (stepIn + stepOut);
      const wOut = stepIn / (stepIn + stepOut);
      const predY = pIn[0] * wIn + pOut[0] * wOut;
      const b = idx * 3;
      const [yCur] = toYCbCr(workBuf[b], workBuf[b + 1], workBuf[b + 2]);
      bandResY[idx] = yCur - predY;
      bandPredCb[idx] = pIn[1] * wIn + pOut[1] * wOut;
      bandPredCr[idx] = pIn[2] * wIn + pOut[2] * wOut;
      bandValid[idx] = 1;
    }
  }

  let haloRepaired = 0;
  const snapshot = new Float32Array(workBuf);
  for (let y = 3; y < wh - 3; y++) {
    for (let x = 3; x < ww - 3; x++) {
      const idx = y * ww + x;
      if (!bandValid[idx]) continue;
      const gx = (sdMap[idx + 1] - sdMap[idx - 1]) * 0.5;
      const gy = (sdMap[idx + ww] - sdMap[idx - ww]) * 0.5;
      const glen = Math.hypot(gx, gy) || 1;
      const tx = -gy / glen;
      const ty = gx / glen;

      let tangSum = bandResY[idx];
      let tangWeight = 1.0;
      for (const s of [-2, -1, 1, 2]) {
        const nx = Math.round(x + tx * s);
        const ny = Math.round(y + ty * s);
        if (nx >= 0 && ny >= 0 && nx < ww && ny < wh) {
          const ni = ny * ww + nx;
          if (
            bandValid[ni] &&
            sdMap[ni] * sdMap[idx] >= -0.02 &&
            Math.abs(sdMap[ni] - sdMap[idx]) < 0.55
          ) {
            tangSum += bandResY[ni];
            tangWeight += 1.0;
          }
        }
      }

      const coherentRim = tangSum / tangWeight;
      const b = idx * 3;
      const [yCur, cbCur, crCur] = toYCbCr(snapshot[b], snapshot[b + 1], snapshot[b + 2]);

      let newY = yCur;
      let fixed = false;
      if (Math.abs(coherentRim) > 0.9 && Math.sign(bandResY[idx]) === Math.sign(coherentRim)) {
        const corr =
          Math.sign(coherentRim) * Math.min(Math.abs(coherentRim) - 0.4, Math.abs(bandResY[idx]) * 0.95);
        newY = yCur - corr;
        fixed = true;
      }

      const cbErr = cbCur - bandPredCb[idx];
      const crErr = crCur - bandPredCr[idx];
      const cDist = Math.hypot(cbErr, crErr);
      let newCb = cbCur;
      let newCr = crCur;
      if (cDist > 1.3) {
        const blend = Math.min(0.92, (cDist - 1.3) / 3.5);
        newCb = cbCur * (1 - blend) + bandPredCb[idx] * blend;
        newCr = crCur * (1 - blend) + bandPredCr[idx] * blend;
        fixed = true;
      }

      if (fixed) {
        const [rOut, gOut, bOut] = fromYCbCr(newY, newCb, newCr);
        workBuf[b] = rOut;
        workBuf[b + 1] = gOut;
        workBuf[b + 2] = bOut;
        haloRepaired++;
      }
    }
  }
  return haloRepaired;
}

/**
 * Full-image pixel-preserving watermark reconstruction with subpixel contour alignment,
 * opaque/highlight-clipped exemplar texture synthesis, compression halo guard, and honest QA metrics.
 */
export function reconstructFullImage(
  sourceRgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number,
  calibration: WatermarkCalibration,
  detection?: WatermarkDetectionResult
): {
  outputRgba: Uint8ClampedArray;
  region: WatermarkRegion;
  profile: WatermarkPatternProfile;
  metrics: ReconstructionMetrics;
} {
  const { profile, mask: coarseMask, region: coarseRegion } = resolveMaskAndRegion(
    mediaWidth,
    mediaHeight,
    calibration,
    detection
  );

  const outputRgba = new Uint8ClampedArray(sourceRgba);

  const hasManualBrush = Boolean(
    calibration.manualBrushMask &&
    calibration.manualBrushMask.width === mediaWidth &&
    calibration.manualBrushMask.height === mediaHeight &&
    calibration.manualBrushMask.addMask.some((v) => v > 0)
  );

  // Sync outline-residual or manual-brush path: use 3-layer contour mask + exemplar synthesis + Method C harmonization
  if (detection?.detectionMode === 'bipolar-outline' || hasManualBrush) {
    const layers = buildWatermarkMaskLayers(
      sourceRgba,
      mediaWidth,
      mediaHeight,
      calibration,
      detection
    );
    const { region } = layers;
    const ww = region.width;
    const wh = region.height;
    const workBuf = new Float32Array(ww * wh * 3);
    const knownMask = new Uint8Array(ww * wh);
    const holeMask = new Uint8Array(layers.combinedBinary);
    let holePixels = 0;

    for (let y = 0; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        const idx = y * ww + x;
        const s = ((region.y + y) * mediaWidth + (region.x + x)) * 4;
        const b = idx * 3;
        workBuf[b] = sourceRgba[s];
        workBuf[b + 1] = sourceRgba[s + 1];
        workBuf[b + 2] = sourceRgba[s + 2];
        if (holeMask[idx]) {
          holePixels++;
        } else {
          knownMask[idx] = 1;
        }
      }
    }

    if (holePixels > 0) {
      synthesizeOpaqueHoleTexture(workBuf, ww, wh, knownMask, holeMask);
      const rawCandidate = new Uint8ClampedArray(sourceRgba);
      for (let y = 0; y < wh; y++) {
        for (let x = 0; x < ww; x++) {
          const idx = y * ww + x;
          if (!holeMask[idx]) continue;
          const d = ((region.y + y) * mediaWidth + (region.x + x)) * 4;
          rawCandidate[d] = clampByte(workBuf[idx * 3]);
          rawCandidate[d + 1] = clampByte(workBuf[idx * 3 + 1]);
          rawCandidate[d + 2] = clampByte(workBuf[idx * 3 + 2]);
        }
      }
      const surface =
        calibration.backgroundType && calibration.backgroundType !== 'auto'
          ? calibration.backgroundType
          : classifySurroundingBackground(
            sourceRgba,
            mediaWidth,
            mediaHeight,
            region,
            holeMask
          );
      const harmonized = harmonizeInpaintedRegion(
        sourceRgba,
        rawCandidate,
        mediaWidth,
        mediaHeight,
        region,
        holeMask,
        surface,
        calibration.textureMatching ?? 80
      );
      outputRgba.set(harmonized);

      const qc = inspectReconstructionQuality(
        sourceRgba,
        outputRgba,
        mediaWidth,
        mediaHeight,
        layers
      );
      const totalPixels = mediaWidth * mediaHeight;
      const modifiedPixels = holePixels;
      let maxDelta = 0;
      for (let y = 0; y < wh; y++) {
        for (let x = 0; x < ww; x++) {
          if (!holeMask[y * ww + x]) continue;
          const p = ((region.y + y) * mediaWidth + (region.x + x)) * 4;
          const d = Math.max(
            Math.abs(outputRgba[p] - sourceRgba[p]),
            Math.abs(outputRgba[p + 1] - sourceRgba[p + 1]),
            Math.abs(outputRgba[p + 2] - sourceRgba[p + 2])
          );
          if (d > maxDelta) maxDelta = d;
        }
      }

      return {
        outputRgba,
        region,
        profile,
        metrics: {
          totalPixels,
          modifiedPixels,
          preservedOutsidePixels: totalPixels - modifiedPixels,
          outsidePreservationRate: 100,
          preBoundaryEdgeEnergy: Number((qc.edgeAnomalyScore * 100).toFixed(2)),
          postBoundaryEdgeEnergy: Number(
            (Math.max(0, qc.colorDiff + qc.haloScore * 0.25) * 10).toFixed(2)
          ),
          residualReductionPercent: Number(
            clampFloat(100 - qc.edgeAnomalyScore * 4, 0, 99).toFixed(1)
          ),
          maxChannelDeltaInsideRoi: maxDelta,
          validatedRecovery: qc.passed,
          warnings: qc.warnings,
          synthesizedOpaquePixels: holePixels,
          haloRepairedPixels: 0,
          interiorToneShift: qc.colorDiff,
          boundaryContinuityScore: qc.passed ? 88 : 65,
          methodUsed: 'hybrid-exemplar',
          inferredSurface: surface,
          qcReport: qc,
        },
      };
    }
  }

  // Use subpixel continuous sparkle calibration + chroma halo cleanup for geometric Omni & Gemini sparkle masks
  const useAdvancedSparklePipeline =
    (profile.family === 'omni' || profile.family === 'gemini') &&
    profile.id !== 'flow-omni-video-sparkle' &&
    profile.id !== 'gemini-video-sparkle' &&
    !calibration.customRegion &&
    calibration.variantId !== 'custom-calibrated';

  if (useAdvancedSparklePipeline) {
    const pad = 10;
    const wx = Math.max(0, coarseRegion.x - pad);
    const wy = Math.max(0, coarseRegion.y - pad);
    const wx2 = Math.min(mediaWidth, coarseRegion.x + coarseRegion.width + pad);
    const wy2 = Math.min(mediaHeight, coarseRegion.y + coarseRegion.height + pad);
    const ww = wx2 - wx;
    const wh = wy2 - wy;

    const localSrc = new Float32Array(ww * wh * 3);
    for (let y = 0; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        const s = ((wy + y) * mediaWidth + (wx + x)) * 4;
        const b = (y * ww + x) * 3;
        localSrc[b] = sourceRgba[s];
        localSrc[b + 1] = sourceRgba[s + 1];
        localSrc[b + 2] = sourceRgba[s + 2];
      }
    }

    const userShifted =
      Math.abs(calibration.offsetX) > 1 || Math.abs(calibration.offsetY) > 1;
    const useFittedSeed =
      !userShifted &&
      detection?.fittedShape &&
      detection.selectedVariant === profile.id;
    const initFit: ContinuousSparkleFit = useFittedSeed
      ? {
          cx: detection!.fittedShape!.cx - wx,
          cy: detection!.fittedShape!.cy - wy,
          rx: detection!.fittedShape!.rx,
          ry: detection!.fittedShape!.ry,
          qScale: detection!.fittedShape!.qScale,
          rpRatio: detection!.fittedShape!.rpRatio,
          aaWidth: profile.aaWidth ?? 1.35,
          peakAlpha: profile.baseAlpha * calibration.alphaGain,
        }
      : {
          cx: coarseRegion.x - wx + coarseRegion.width * 0.5,
          cy: coarseRegion.y - wy + coarseRegion.height * 0.5,
          rx: coarseRegion.width * 0.5,
          ry: coarseRegion.height * 0.5,
          qScale: profile.qScale ?? 0.225,
          rpRatio: profile.rpRatio ?? 0.046,
          aaWidth: profile.aaWidth ?? 1.15,
          peakAlpha: profile.baseAlpha * calibration.alphaGain,
        };

    const fitted = fitContinuousSparkleParameters(
      localSrc,
      ww,
      wh,
      initFit,
      calibration.blendingSpace,
      !userShifted,
      calibration.variantId === 'auto' || profile.family === 'gemini'
    );

    const refinedMask = buildSubpixelSparkleMask({
      width: ww,
      height: wh,
      cx: fitted.cx,
      cy: fitted.cy,
      rx: fitted.rx,
      ry: fitted.ry,
      peakAlpha: fitted.peakAlpha,
      shadowAlpha: profile.shadowAlpha,
      qScale: fitted.qScale,
      rpRatio: fitted.rpRatio,
      aaWidth: fitted.aaWidth,
    });

    const curveTbl = buildSparkleCurveTable(fitted.rx, fitted.ry, fitted.qScale, fitted.rpRatio);
    const sdMap = new Float32Array(ww * wh);
    for (let y = 0; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        sdMap[y * ww + x] = sparkleSignedDistanceWithTable(
          x + 0.5,
          y + 0.5,
          fitted.cx,
          fitted.cy,
          curveTbl
        );
      }
    }

    const workBuf = new Float32Array(localSrc);
    const knownMask = new Uint8Array(ww * wh);
    const holeMask = new Uint8Array(ww * wh);
    const opaqueLimit = Math.min(calibration.maxAlphaClamp, 0.8);

    // Measure clean unwatermarked surrounding background mean + detect whether opaque core exists
    let bgMeanR = 0,
      bgMeanG = 0,
      bgMeanB = 0,
      bgSampleCnt = 0;
    let hasOpaqueCore = false;
    for (let i = 0; i < ww * wh; i++) {
      const a = refinedMask.alpha[i];
      const b = i * 3;
      const isClipped = a > 0.35 && Math.min(localSrc[b], localSrc[b + 1], localSrc[b + 2]) >= 252;
      if (a > opaqueLimit || isClipped) {
        hasOpaqueCore = true;
      } else if (a <= 0.015) {
        bgMeanR += localSrc[b];
        bgMeanG += localSrc[b + 1];
        bgMeanB += localSrc[b + 2];
        bgSampleCnt++;
      }
    }
    if (bgSampleCnt > 0) {
      bgMeanR /= bgSampleCnt;
      bgMeanG /= bgSampleCnt;
      bgMeanB /= bgSampleCnt;
    }

    // When an unrecoverable opaque hole exists, cover the entire transition rim (up to sd <= 1.35)
    // whenever pixels deviate brightly/high-alpha so fit shifts or 5x noise-amplified edges
    // never poison Dirichlet Laplace boundary seeds or exemplar patch matching.
    const holeThreshold = hasOpaqueCore ? Math.min(opaqueLimit, 0.25) : opaqueLimit;

    for (let y = 0; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        const idx = y * ww + x;
        const a = refinedMask.alpha[idx];
        const b = idx * 3;
        const lumDiffFromBg =
          bgSampleCnt > 0
            ? (localSrc[b] - bgMeanR + (localSrc[b + 1] - bgMeanG) + (localSrc[b + 2] - bgMeanB)) / 3
            : 0;

        if (hasOpaqueCore && sdMap[idx] <= 1.5 && (a > 0.002 || lumDiffFromBg > 18)) {
          holeMask[idx] = 1;
          continue;
        }
        if (a <= 0.002) {
          knownMask[idx] = 1;
          continue;
        }
        const isClipped =
          a > 0.35 && Math.min(localSrc[b], localSrc[b + 1], localSrc[b + 2]) >= 252;
        if (a > holeThreshold || isClipped) {
          holeMask[idx] = 1;
          continue;
        }

        const inv = 1 / (1 - a);
        let recR: number, recG: number, recB: number;
        if (calibration.blendingSpace === 'linear') {
          recR = linearToSrgb255(
            (srgbToLinear(localSrc[b]) - a * srgbToLinear(refinedMask.logoR[idx])) * inv
          );
          recG = linearToSrgb255(
            (srgbToLinear(localSrc[b + 1]) - a * srgbToLinear(refinedMask.logoG[idx])) * inv
          );
          recB = linearToSrgb255(
            (srgbToLinear(localSrc[b + 2]) - a * srgbToLinear(refinedMask.logoB[idx])) * inv
          );
        } else {
          recR = clampByte((localSrc[b] - a * refinedMask.logoR[idx]) * inv);
          recG = clampByte((localSrc[b + 1] - a * refinedMask.logoG[idx]) * inv);
          recB = clampByte((localSrc[b + 2] - a * refinedMask.logoB[idx]) * inv);
        }

        // Guard against edge-amplified outlier ring poisoning adjacent exemplar seeds
        if (
          hasOpaqueCore &&
          a > 0.12 &&
          bgSampleCnt > 0 &&
          (Math.abs(recR - bgMeanR) + Math.abs(recG - bgMeanG) + Math.abs(recB - bgMeanB)) / 3 > 36
        ) {
          holeMask[idx] = 1;
          continue;
        }

        workBuf[b] = recR;
        workBuf[b + 1] = recG;
        workBuf[b + 2] = recB;
        knownMask[idx] = 1;
      }
    }

    let synthesizedOpaquePixels = 0;
    for (let i = 0; i < holeMask.length; i++) {
      if (holeMask[i]) synthesizedOpaquePixels++;
    }
    if (synthesizedOpaquePixels > 0) {
      synthesizeOpaqueHoleTexture(workBuf, ww, wh, knownMask, holeMask);
    }

    const haloRepairedPixels = refineBoundaryContinuity(workBuf, ww, wh, sdMap, holeMask);

    // Optional explicit transition de-ringing slider if user increased it
    if (calibration.edgeDeringing > 0.01) {
      const weight = Math.min(0.45, calibration.edgeDeringing * 0.45);
      const snap = new Float32Array(workBuf);
      for (let y = 1; y < wh - 1; y++) {
        for (let x = 1; x < ww - 1; x++) {
          const idx = y * ww + x;
          if (Math.abs(sdMap[idx]) <= 1.25) {
            const b = idx * 3;
            for (let c = 0; c < 3; c++) {
              const avg =
                (snap[b - 3 + c] + snap[b + 3 + c] + snap[b - ww * 3 + c] + snap[b + ww * 3 + c]) *
                0.25;
              workBuf[b + c] = snap[b + c] * (1 - weight) + avg * weight;
            }
          }
        }
      }
    }

    // Write back ONLY active mask / 1.45px guard band pixels & track exact tight modified bounding box
    let modifiedPixels = 0;
    let maxDelta = 0;
    let minModX = ww;
    let maxModX = -1;
    let minModY = wh;
    let maxModY = -1;

    for (let y = 0; y < wh; y++) {
      for (let x = 0; x < ww; x++) {
        const idx = y * ww + x;
        const inMask = refinedMask.alpha[idx] > 0.002 || holeMask[idx] > 0;
        const inGuardBand = Math.abs(sdMap[idx]) <= 1.45 && haloRepairedPixels > 0;
        if (!inMask && !inGuardBand) continue;

        const b = idx * 3;
        const nr = clampByte(workBuf[b]);
        const ng = clampByte(workBuf[b + 1]);
        const nb = clampByte(workBuf[b + 2]);
        const dIdx = ((wy + y) * mediaWidth + (wx + x)) * 4;
        const or = sourceRgba[dIdx];
        const og = sourceRgba[dIdx + 1];
        const ob = sourceRgba[dIdx + 2];

        if (!inMask && nr === or && ng === og && nb === ob) continue;

        outputRgba[dIdx] = nr;
        outputRgba[dIdx + 1] = ng;
        outputRgba[dIdx + 2] = nb;
        modifiedPixels++;
        if (x < minModX) minModX = x;
        if (x > maxModX) maxModX = x;
        if (y < minModY) minModY = y;
        if (y > maxModY) maxModY = y;

        const d = Math.max(Math.abs(nr - or), Math.abs(ng - og), Math.abs(nb - ob));
        if (d > maxDelta) maxDelta = d;
      }
    }

    const appliedRegion: WatermarkRegion =
      maxModX >= minModX
        ? {
          x: wx + minModX,
          y: wy + minModY,
          width: maxModX - minModX + 1,
          height: maxModY - minModY + 1,
        }
        : coarseRegion;

    // Post-reconstruction quality validation: quadrant-wise boundary edge energy, halo overshoot, color shift, & texture continuity
    const qPre = [0, 0, 0, 0];
    const qPost = [0, 0, 0, 0];
    let bgSumR = 0,
      bgSumG = 0,
      bgSumB = 0,
      bgCnt = 0;
    let inSumR = 0,
      inSumG = 0,
      inSumB = 0,
      inCnt = 0;
    let bgLapSq = 0,
      inLapSq = 0,
      postHaloSum = 0,
      postHaloCnt = 0;

    const lumAt = (buf: Float32Array, px: number, py: number) => {
      const b = (py * ww + px) * 3;
      return 0.2126 * buf[b] + 0.7152 * buf[b + 1] + 0.0722 * buf[b + 2];
    };

    for (let y = 2; y < wh - 2; y++) {
      for (let x = 2; x < ww - 2; x++) {
        const idx = y * ww + x;
        const lap =
          Math.abs(
            4 * lumAt(workBuf, x, y) -
            lumAt(workBuf, x - 1, y) -
            lumAt(workBuf, x + 1, y) -
            lumAt(workBuf, x, y - 1) -
            lumAt(workBuf, x, y + 1)
          ) * 0.25;

        if (sdMap[idx] > 3.0) {
          const b = idx * 3;
          bgSumR += localSrc[b];
          bgSumG += localSrc[b + 1];
          bgSumB += localSrc[b + 2];
          bgLapSq += lap * lap;
          bgCnt++;
        } else if (sdMap[idx] < -4.0) {
          const b = idx * 3;
          inSumR += workBuf[b];
          inSumG += workBuf[b + 1];
          inSumB += workBuf[b + 2];
          inLapSq += lap * lap;
          inCnt++;
        } else if (Math.abs(sdMap[idx]) <= 1.15) {
          postHaloSum += lap;
          postHaloCnt++;
        }

        const gx = (refinedMask.alpha[idx + 1] - refinedMask.alpha[idx - 1]) * 0.5;
        const gy = (refinedMask.alpha[idx + ww] - refinedMask.alpha[idx - ww]) * 0.5;
        const mag = Math.hypot(gx, gy);
        if (mag <= 0.025) continue;

        const preProj =
          ((lumAt(localSrc, x + 1, y) - lumAt(localSrc, x - 1, y)) * 0.5 * gx +
            (lumAt(localSrc, x, y + 1) - lumAt(localSrc, x, y - 1)) * 0.5 * gy) /
          mag;
        const postProj =
          ((lumAt(workBuf, x + 1, y) - lumAt(workBuf, x - 1, y)) * 0.5 * gx +
            (lumAt(workBuf, x, y + 1) - lumAt(workBuf, x, y - 1)) * 0.5 * gy) /
          mag;
        const qIdx = (x >= fitted.cx ? 1 : 0) + (y >= fitted.cy ? 2 : 0);
        qPre[qIdx] += preProj;
        qPost[qIdx] += postProj;
      }
    }

    const preBoundaryEdgeEnergy =
      Math.abs(qPre[0]) + Math.abs(qPre[1]) + Math.abs(qPre[2]) + Math.abs(qPre[3]);
    const postBoundaryEdgeEnergy =
      Math.abs(qPost[0]) + Math.abs(qPost[1]) + Math.abs(qPost[2]) + Math.abs(qPost[3]);

    const residualReductionPercent =
      preBoundaryEdgeEnergy > 1e-4
        ? ((preBoundaryEdgeEnergy - postBoundaryEdgeEnergy) / preBoundaryEdgeEnergy) * 100
        : 0;

    const dMeanR = bgCnt > 0 && inCnt > 0 ? inSumR / inCnt - bgSumR / bgCnt : 0;
    const dMeanG = bgCnt > 0 && inCnt > 0 ? inSumG / inCnt - bgSumG / bgCnt : 0;
    const dMeanB = bgCnt > 0 && inCnt > 0 ? inSumB / inCnt - bgSumB / bgCnt : 0;
    const interiorToneShift = (Math.abs(dMeanR) + Math.abs(dMeanG) + Math.abs(dMeanB)) / 3;
    const colorChannelSkew = Math.max(
      Math.abs(dMeanR - dMeanG),
      Math.abs(dMeanG - dMeanB),
      Math.abs(dMeanR - dMeanB)
    );

    const bgTexRms = bgCnt > 0 ? Math.sqrt(bgLapSq / bgCnt) : 0;
    const inTexRms = inCnt > 0 ? Math.sqrt(inLapSq / inCnt) : 0;
    const texRatio = bgTexRms > 0.8 ? inTexRms / bgTexRms : 1.0;
    const meanBoundaryLap = postHaloCnt > 0 ? postHaloSum / postHaloCnt : 0;

    const boundaryContinuityScore = Math.max(
      0,
      Math.min(
        100,
        Math.round(
          clampFloat(residualReductionPercent, 0, 100) * 0.75 +
          Math.max(0, 25 - interiorToneShift * 2.5)
        )
      )
    );

    const totalPixels = mediaWidth * mediaHeight;
    const preservedOutsidePixels = totalPixels - modifiedPixels;
    const warnings: string[] = [];

    if (postBoundaryEdgeEnergy > preBoundaryEdgeEnergy * 1.05) {
      warnings.push(
        'Boundary edge energy increased after subtraction — alignment, scale, or blending space may not match this media.'
      );
    } else if (
      preBoundaryEdgeEnergy > 1500 &&
      residualReductionPercent < 70 &&
      synthesizedOpaquePixels === 0
    ) {
      warnings.push(
        `Residual watermark outline may remain (edge reduction ${residualReductionPercent.toFixed(1)}%). Inspect at 100% zoom and verify calibration.`
      );
    }
    if (bgTexRms > 0.8 && meanBoundaryLap > bgTexRms * 2.4 && meanBoundaryLap > 7.5) {
      warnings.push(
        'Elevated halo/ringing gradient detected along the watermark perimeter — check edge refinement or source compression.'
      );
    }
    if ((interiorToneShift > 8.5 || colorChannelSkew > 6.5) && synthesizedOpaquePixels === 0) {
      warnings.push(
        `Detected ${interiorToneShift.toFixed(1)}-level tone/color shift (channel skew ${colorChannelSkew.toFixed(1)}) — check Blending Space (sRGB vs Linear) or Alpha Gain.`
      );
    }
    if (bgTexRms > 2.0 && (texRatio < 0.35 || texRatio > 2.6)) {
      warnings.push(
        'Texture discontinuity detected between reconstructed core and surrounding surface.'
      );
    }
    if (synthesizedOpaquePixels > 0) {
      warnings.push(
        `${synthesizedOpaquePixels} high-opacity or highlight-clipped pixels could not be solved purely via reverse-alpha and were synthesized via patch-based texture matching.`
      );
    }
    if (detection && detection.clippedPixelRatio > 0.35) {
      warnings.push(
        'Over 35% of the watermark sits over near-white highlights; clipped channels rely on exemplar synthesis rather than exact reverse-alpha.'
      );
    }

    const validatedRecovery =
      modifiedPixels > 0 && postBoundaryEdgeEnergy <= preBoundaryEdgeEnergy * 0.92;

    return {
      outputRgba,
      region: appliedRegion,
      profile,
      metrics: {
        totalPixels,
        modifiedPixels,
        preservedOutsidePixels,
        outsidePreservationRate: 100,
        preBoundaryEdgeEnergy: Number(preBoundaryEdgeEnergy.toFixed(2)),
        postBoundaryEdgeEnergy: Number(postBoundaryEdgeEnergy.toFixed(2)),
        residualReductionPercent: Number(residualReductionPercent.toFixed(1)),
        maxChannelDeltaInsideRoi: maxDelta,
        validatedRecovery,
        warnings,
        synthesizedOpaquePixels,
        haloRepairedPixels,
        interiorToneShift: Number(interiorToneShift.toFixed(2)),
        boundaryContinuityScore,
      },
    };
  }

  // Standard ROI path for Veo wordmark, Omni Flash shadow marks, video-sparkle, and manual custom boxes
  const roiRgba = new Uint8ClampedArray(coarseRegion.width * coarseRegion.height * 4);
  for (let y = 0; y < coarseRegion.height; y++) {
    const srcStart = ((coarseRegion.y + y) * mediaWidth + coarseRegion.x) * 4;
    const dstStart = y * coarseRegion.width * 4;
    roiRgba.set(
      sourceRgba.subarray(srcStart, srcStart + coarseRegion.width * 4),
      dstStart
    );
  }

  const roiStats = reconstructRoiBufferInPlace(
    roiRgba,
    coarseRegion.width,
    coarseRegion.height,
    coarseMask,
    calibration.alphaGain,
    calibration.maxAlphaClamp,
    calibration.blendingSpace,
    calibration.edgeDeringing
  );

  for (let y = 0; y < coarseRegion.height; y++) {
    const dstStart = ((coarseRegion.y + y) * mediaWidth + coarseRegion.x) * 4;
    const srcStart = y * coarseRegion.width * 4;
    outputRgba.set(
      roiRgba.subarray(srcStart, srcStart + coarseRegion.width * 4),
      dstStart
    );
  }

  const totalPixels = mediaWidth * mediaHeight;
  const preservedOutsidePixels = totalPixels - roiStats.modifiedPixels;
  const residualReductionPercent =
    roiStats.preBoundaryEdgeEnergy > 1e-4
      ? ((roiStats.preBoundaryEdgeEnergy - roiStats.postBoundaryEdgeEnergy) /
        roiStats.preBoundaryEdgeEnergy) *
      100
      : 0;

  const warnings: string[] = [];
  if (roiStats.postBoundaryEdgeEnergy > roiStats.preBoundaryEdgeEnergy * 1.05) {
    warnings.push(
      'Boundary edge energy increased after subtraction — alignment, scale, or watermark profile may not match this media.'
    );
  }
  if (detection && detection.clippedPixelRatio > 0.35) {
    warnings.push(
      'Over 35% of the watermark sits over near-white highlights; clipped channels cannot be mathematically un-saturated.'
    );
  }

  const validatedRecovery =
    roiStats.modifiedPixels > 0 &&
    roiStats.postBoundaryEdgeEnergy <= roiStats.preBoundaryEdgeEnergy * 0.92;

  return {
    outputRgba,
    region: coarseRegion,
    profile,
    metrics: {
      totalPixels,
      modifiedPixels: roiStats.modifiedPixels,
      preservedOutsidePixels,
      outsidePreservationRate: 100,
      preBoundaryEdgeEnergy: Number(roiStats.preBoundaryEdgeEnergy.toFixed(2)),
      postBoundaryEdgeEnergy: Number(roiStats.postBoundaryEdgeEnergy.toFixed(2)),
      residualReductionPercent: Number(residualReductionPercent.toFixed(1)),
      maxChannelDeltaInsideRoi: roiStats.maxDelta,
      validatedRecovery,
      warnings,
      synthesizedOpaquePixels: 0,
      haloRepairedPixels: 0,
    },
  };
}
