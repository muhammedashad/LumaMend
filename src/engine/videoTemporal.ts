import {
  buildSparkleCurveTable,
  sparkleSignedDistanceWithTable,
} from './profiles';
import {
  buildWatermarkMaskLayers,
  detectOutlineWatermark,
} from './maskDetector';
import {
  classifySurroundingBackground,
  harmonizeInpaintedRegion,
} from './harmonizer';
import {
  fitContinuousSparkleParameters,
  detectWatermark,
  reconstructRoiBufferInPlace,
  refineBoundaryContinuity,
  resolveMaskAndRegion,
  synthesizeOpaqueHoleTexture,
} from './reverseAlpha';
import type {
  BackgroundSurfaceType,
  ManualBrushMaskData,
  ReconstructionQualityMode,
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkRegion,
} from './types';

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function clampFloat(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export interface OpticalFlowEstimate {
  dx: number;
  dy: number;
  fbErr: number;
  warpedMad: number;
  unmaskedMad: number;
  corr: number;
  meanDeltaR: number;
  meanDeltaG: number;
  meanDeltaB: number;
  flowConfidence: number;
  sceneCut: boolean;
}

export interface VideoTemporalMeanAnalysis {
  hasStrongOutline: boolean;
  refinedRegion: WatermarkRegion;
  refinedAlphaGain?: number;
  outlineOverrideDetection: WatermarkDetectionResult | null;
}

function buildPatchLuma(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const n = w * h;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    out[i] = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
  }
  return out;
}

function sampleFloatBilinear(
  buf: Float32Array,
  w: number,
  h: number,
  fx: number,
  fy: number
): number {
  const x0 = Math.max(0, Math.min(w - 2, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(h - 2, Math.floor(fy)));
  const tx = clampFloat(fx - x0, 0, 1);
  const ty = clampFloat(fy - y0, 0, 1);
  const r0 = y0 * w + x0;
  const r1 = r0 + w;
  return (
    (buf[r0] * (1 - tx) + buf[r0 + 1] * tx) * (1 - ty) +
    (buf[r1] * (1 - tx) + buf[r1 + 1] * tx) * ty
  );
}

function sampleRgbaBilinearInto(
  src: Uint8ClampedArray,
  w: number,
  h: number,
  fx: number,
  fy: number,
  outRgb: [number, number, number]
): void {
  const x0 = Math.max(0, Math.min(w - 2, Math.floor(fx)));
  const y0 = Math.max(0, Math.min(h - 2, Math.floor(fy)));
  const tx = clampFloat(fx - x0, 0, 1);
  const ty = clampFloat(fy - y0, 0, 1);
  const i00 = (y0 * w + x0) * 4;
  const i10 = (y0 * w + x0 + 1) * 4;
  const i01 = ((y0 + 1) * w + x0) * 4;
  const i11 = ((y0 + 1) * w + x0 + 1) * 4;
  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;
  outRgb[0] = src[i00] * w00 + src[i10] * w10 + src[i01] * w01 + src[i11] * w11;
  outRgb[1] = src[i00 + 1] * w00 + src[i10 + 1] * w10 + src[i01 + 1] * w01 + src[i11 + 1] * w11;
  outRgb[2] = src[i00 + 2] * w00 + src[i10 + 2] * w10 + src[i01 + 2] * w01 + src[i11 + 2] * w11;
}

/**
 * Computes temporal-mean watermark properties across sampled video frames.
 * Static watermarks average into clean silhouettes while moving water/textures smooth out.
 */
export function analyzeVideoTemporalSignature(
  sampledFrames: Array<{ rgba: Uint8ClampedArray; width: number; height: number }>,
  detection: WatermarkDetectionResult,
  calibration: WatermarkCalibration
): VideoTemporalMeanAnalysis {
  if (sampledFrames.length === 0) {
    return {
      hasStrongOutline: detection.detectionMode === 'bipolar-outline',
      refinedRegion: detection.region,
      outlineOverrideDetection: null,
    };
  }

  const w = sampledFrames[0].width;
  const h = sampledFrames[0].height;
  const meanRgba = new Uint8ClampedArray(w * h * 4);
  const invN = 1 / sampledFrames.length;

  // Only average full frames when dimensions match consistently
  const validFrames = sampledFrames.filter((f) => f.width === w && f.height === h);
  if (validFrames.length >= 2) {
    const cornerPad = Math.min(w, h, 260);
    const regions = [
      { x0: w - cornerPad, y0: h - cornerPad, x1: w, y1: h },
      { x0: 0, y0: h - cornerPad, x1: cornerPad, y1: h },
      { x0: w - cornerPad, y0: 0, x1: w, y1: cornerPad },
    ];
    for (const r of regions) {
      for (let y = Math.max(0, r.y0); y < Math.min(h, r.y1); y++) {
        for (let x = Math.max(0, r.x0); x < Math.min(w, r.x1); x++) {
          const p = (y * w + x) * 4;
          let sr = 0;
          let sg = 0;
          let sb = 0;
          for (let f = 0; f < validFrames.length; f++) {
            const d = validFrames[f].rgba;
            sr += d[p];
            sg += d[p + 1];
            sb += d[p + 2];
          }
          meanRgba[p] = clampByte(sr * invN);
          meanRgba[p + 1] = clampByte(sg * invN);
          meanRgba[p + 2] = clampByte(sb * invN);
          meanRgba[p + 3] = 255;
        }
      }
    }
  } else {
    meanRgba.set(sampledFrames[0].rgba);
  }

  // Re-check temporal-mean image with outline detector when initial single-frame confidence was modest
  let outlineOverride: WatermarkDetectionResult | null = null;
  if (
    detection.status !== 'detected-validated' ||
    detection.confidence < 0.72
  ) {
    outlineOverride = detectOutlineWatermark(meanRgba, w, h);
  }

  const activeDet =
    outlineOverride && outlineOverride.confidence > detection.confidence
      ? outlineOverride
      : detection;

  const resolved = resolveMaskAndRegion(w, h, calibration, activeDet);
  let refinedRegion = resolved.region;
  let refinedAlphaGain: number | undefined;
  let hasStrongOutline = activeDet.detectionMode === 'bipolar-outline';

  // Run subpixel continuous sparkle fit on the temporal-mean ROI when variant is sparkle-based
  if (resolved.profile.id !== 'flow-veo-wordmark') {
    const pad = 12;
    const x0 = Math.max(0, resolved.region.x - pad);
    const y0 = Math.max(0, resolved.region.y - pad);
    const x1 = Math.min(w, resolved.region.x + resolved.region.width + pad);
    const y1 = Math.min(h, resolved.region.y + resolved.region.height + pad);
    const ww = x1 - x0;
    const wh = y1 - y0;
    if (ww >= 24 && wh >= 24) {
      const localSrc = new Float32Array(ww * wh * 3);
      for (let y = 0; y < wh; y++) {
        for (let x = 0; x < ww; x++) {
          const s = ((y0 + y) * w + (x0 + x)) * 4;
          const d = (y * ww + x) * 3;
          localSrc[d] = meanRgba[s];
          localSrc[d + 1] = meanRgba[s + 1];
          localSrc[d + 2] = meanRgba[s + 2];
        }
      }
      const rx = resolved.region.width * 0.5;
      const ry = resolved.region.height * 0.5;
      const cx0 = resolved.region.x - x0 + rx;
      const cy0 = resolved.region.y - y0 + ry;
      const fit = fitContinuousSparkleParameters(
        localSrc,
        ww,
        wh,
        {
          cx: cx0,
          cy: cy0,
          rx,
          ry,
          qScale: resolved.profile.qScale ?? 0.225,
          rpRatio: resolved.profile.rpRatio ?? 0.045,
          aaWidth: resolved.profile.aaWidth ?? 1.25,
          peakAlpha: resolved.profile.baseAlpha * calibration.alphaGain,
        },
        calibration.blendingSpace,
        true,
        true
      );

      if (resolved.profile.baseAlpha > 0.05 && Number.isFinite(fit.peakAlpha)) {
        const solvedGain = clampFloat(fit.peakAlpha / resolved.profile.baseAlpha, 0.36, 1.35);
        refinedAlphaGain = Number(solvedGain.toFixed(2));
      }

      // Update integer bounding box only if continuous center shifted meaningfully without drifting far
      const globalCx = x0 + fit.cx;
      const globalCy = y0 + fit.cy;
      if (Math.hypot(globalCx - (resolved.region.x + rx), globalCy - (resolved.region.y + ry)) <= 6) {
        const newRx = Math.round(fit.rx);
        const newRy = Math.round(fit.ry);
        refinedRegion = {
          x: Math.max(0, Math.min(w - newRx * 2, Math.round(globalCx - newRx))),
          y: Math.max(0, Math.min(h - newRy * 2, Math.round(globalCy - newRy))),
          width: newRx * 2,
          height: newRy * 2,
        };
      }

      // Check contour halo ring strength on temporal mean to detect H.264 4:2:0 outlines
      const roiTmp = new Uint8ClampedArray(resolved.region.width * resolved.region.height * 4);
      for (let y = 0; y < resolved.region.height; y++) {
        const srcOff = ((resolved.region.y + y) * w + resolved.region.x) * 4;
        roiTmp.set(meanRgba.subarray(srcOff, srcOff + resolved.region.width * 4), y * resolved.region.width * 4);
      }
      const recStats = reconstructRoiBufferInPlace(
        roiTmp,
        resolved.region.width,
        resolved.region.height,
        resolved.mask,
        refinedAlphaGain ?? calibration.alphaGain,
        calibration.maxAlphaClamp,
        calibration.blendingSpace,
        calibration.edgeDeringing
      );
      const redPct =
        recStats.preBoundaryEdgeEnergy > 0
          ? ((recStats.preBoundaryEdgeEnergy - recStats.postBoundaryEdgeEnergy) /
            recStats.preBoundaryEdgeEnergy) *
          100
          : 100;
      if (recStats.postBoundaryEdgeEnergy > 24 && redPct < 55) {
        hasStrongOutline = true;
      }
    }
  }

  return {
    hasStrongOutline,
    refinedRegion,
    refinedAlphaGain,
    outlineOverrideDetection: outlineOverride,
  };
}

/**
 * Coarse-to-fine masked Lucas-Kanade optical flow over unmasked exterior perimeter pixels.
 * Enforces scene-cut rejection and forward-backward consistency to prevent ghosting.
 */
export function estimateMaskedOpticalFlow(
  prevLuma: Float32Array,
  currLuma: Float32Array,
  prevRgba: Uint8ClampedArray,
  currRgba: Uint8ClampedArray,
  maskBinary: Uint8Array,
  pw: number,
  ph: number
): OpticalFlowEstimate {
  const margin = 9;
  let validCount = 0;
  let sumPrev = 0;
  let sumCurr = 0;
  let sadRaw = 0;
  let dr = 0;
  let dg = 0;
  let db = 0;

  for (let y = margin; y < ph - margin; y++) {
    for (let x = margin; x < pw - margin; x++) {
      const idx = y * pw + x;
      if (maskBinary[idx]) continue;
      const vp = prevLuma[idx];
      const vc = currLuma[idx];
      sumPrev += vp;
      sumCurr += vc;
      sadRaw += Math.abs(vc - vp);
      const p = idx * 4;
      dr += currRgba[p] - prevRgba[p];
      dg += currRgba[p + 1] - prevRgba[p + 1];
      db += currRgba[p + 2] - prevRgba[p + 2];
      validCount++;
    }
  }

  if (validCount < 48) {
    return {
      dx: 0,
      dy: 0,
      fbErr: 99,
      warpedMad: 99,
      unmaskedMad: 99,
      corr: 0,
      meanDeltaR: 0,
      meanDeltaG: 0,
      meanDeltaB: 0,
      flowConfidence: 0,
      sceneCut: true,
    };
  }

  const meanPrev = sumPrev / validCount;
  const meanCurr = sumCurr / validCount;
  const unmaskedMad = sadRaw / validCount;
  const meanDeltaR = dr / validCount;
  const meanDeltaG = dg / validCount;
  const meanDeltaB = db / validCount;
  const lumShift = meanCurr - meanPrev;

  let cov = 0;
  let varP = 0;
  let varC = 0;
  for (let y = margin; y < ph - margin; y += 2) {
    for (let x = margin; x < pw - margin; x += 2) {
      const idx = y * pw + x;
      if (maskBinary[idx]) continue;
      const dp = prevLuma[idx] - meanPrev;
      const dc = currLuma[idx] - meanCurr;
      cov += dp * dc;
      varP += dp * dp;
      varC += dc * dc;
    }
  }
  const denomCorr = Math.sqrt(varP * varC);
  const corr = denomCorr > 1e-4 ? cov / denomCorr : 1;

  // Immediate scene-cut rejection (high luminance jump or structure uncorrelated)
  if (unmaskedMad > 24 || corr < 0.7) {
    return {
      dx: 0,
      dy: 0,
      fbErr: 99,
      warpedMad: unmaskedMad,
      unmaskedMad,
      corr,
      meanDeltaR,
      meanDeltaG,
      meanDeltaB,
      flowConfidence: 0,
      sceneCut: true,
    };
  }

  // 1. Coarse integer block matching in [-8..+8] step 2
  let bestDx = 0;
  let bestDy = 0;
  let bestSad = Number.POSITIVE_INFINITY;

  for (let sdy = -8; sdy <= 8; sdy += 2) {
    for (let sdx = -8; sdx <= 8; sdx += 2) {
      let s = 0;
      let c = 0;
      for (let y = margin; y < ph - margin; y += 2) {
        const sy = y - sdy;
        for (let x = margin; x < pw - margin; x += 2) {
          const idx = y * pw + x;
          if (maskBinary[idx]) continue;
          const sx = x - sdx;
          s += Math.abs(currLuma[idx] - (prevLuma[sy * pw + sx] + lumShift));
          c++;
        }
      }
      const mad = c > 0 ? s / c : 99;
      if (mad < bestSad) {
        bestSad = mad;
        bestDx = sdx;
        bestDy = sdy;
      }
    }
  }

  // Also refine integer +-1 neighborhood around best coarse vector
  let baseDx = bestDx;
  let baseDy = bestDy;
  for (let sdy = bestDy - 1; sdy <= bestDy + 1; sdy++) {
    for (let sdx = bestDx - 1; sdx <= bestDx + 1; sdx++) {
      let s = 0;
      let c = 0;
      for (let y = margin; y < ph - margin; y += 2) {
        const sy = y - sdy;
        for (let x = margin; x < pw - margin; x += 2) {
          const idx = y * pw + x;
          if (maskBinary[idx]) continue;
          const sx = x - sdx;
          s += Math.abs(currLuma[idx] - (prevLuma[sy * pw + sx] + lumShift));
          c++;
        }
      }
      const mad = c > 0 ? s / c : 99;
      if (mad < bestSad) {
        bestSad = mad;
        baseDx = sdx;
        baseDy = sdy;
      }
    }
  }

  // 2. Subpixel Lucas-Kanade Gauss-Newton refinement (forward: prev -> curr)
  let dx = baseDx;
  let dy = baseDy;
  const runLkPass = (
    refLuma: Float32Array,
    movLuma: Float32Array,
    shiftBias: number,
    initX: number,
    initY: number
  ): { vx: number; vy: number } => {
    let vx = initX;
    let vy = initY;
    for (let iter = 0; iter < 4; iter++) {
      let gxx = 0;
      let gxy = 0;
      let gyy = 0;
      let bx = 0;
      let by = 0;
      for (let y = margin; y < ph - margin; y++) {
        for (let x = margin; x < pw - margin; x++) {
          const idx = y * pw + x;
          if (maskBinary[idx]) continue;
          const sx = x - vx;
          const sy = y - vy;
          if (sx < 1 || sy < 1 || sx >= pw - 2 || sy >= ph - 2) continue;
          const ix = (refLuma[idx + 1] - refLuma[idx - 1]) * 0.5;
          const iy = (refLuma[idx + pw] - refLuma[idx - pw]) * 0.5;
          const it = refLuma[idx] - (sampleFloatBilinear(movLuma, pw, ph, sx, sy) + shiftBias);
          gxx += ix * ix;
          gxy += ix * iy;
          gyy += iy * iy;
          bx -= ix * it;
          by -= iy * it;
        }
      }
      const det = gxx * gyy - gxy * gxy;
      if (det < 1e-3) break;
      const stepX = clampFloat((gyy * bx - gxy * by) / det, -1.5, 1.5);
      const stepY = clampFloat((gxx * by - gxy * bx) / det, -1.5, 1.5);
      vx = clampFloat(vx + stepX, -margin + 1, margin - 1);
      vy = clampFloat(vy + stepY, -margin + 1, margin - 1);
      if (Math.hypot(stepX, stepY) < 0.03) break;
    }
    return { vx, vy };
  };

  const fwd = runLkPass(currLuma, prevLuma, lumShift, dx, dy);
  dx = fwd.vx;
  dy = fwd.vy;

  // 3. Reverse Lucas-Kanade (curr -> prev) for forward-backward consistency check
  const bwd = runLkPass(prevLuma, currLuma, -lumShift, -dx, -dy);
  const fbErr = Math.hypot(dx + bwd.vx, dy + bwd.vy);

  // Measure warped MAD on unmasked perimeter ring
  let warpErrSum = 0;
  let warpCount = 0;
  for (let y = margin; y < ph - margin; y++) {
    for (let x = margin; x < pw - margin; x++) {
      const idx = y * pw + x;
      if (maskBinary[idx]) continue;
      const sx = x - dx;
      const sy = y - dy;
      if (sx < 1 || sy < 1 || sx >= pw - 2 || sy >= ph - 2) continue;
      const pred = sampleFloatBilinear(prevLuma, pw, ph, sx, sy) + lumShift;
      warpErrSum += Math.abs(currLuma[idx] - pred);
      warpCount++;
    }
  }
  const warpedMad = warpCount > 0 ? warpErrSum / warpCount : unmaskedMad;

  // Reject sudden scene cuts / uncompensated occlusions if even aligned perimeter diverges heavily
  const sceneCut = warpedMad > 17.5 || (unmaskedMad > 18 && corr < 0.8);
  const flowConfidence = sceneCut
    ? 0
    : clampFloat((1 - warpedMad / 12.5) * (1 - Math.max(0, fbErr - 0.15) / 1.5), 0, 1);

  return {
    dx,
    dy,
    fbErr,
    warpedMad,
    unmaskedMad,
    corr,
    meanDeltaR,
    meanDeltaG,
    meanDeltaB,
    flowConfidence,
    sceneCut,
  };
}

function measureContourRingEnergy(
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  aaEdgeMask: Float32Array,
  combinedBinary: Uint8Array
): number {
  let sum = 0;
  let count = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      if (aaEdgeMask[idx] < 0.25) continue;
      const cIdx = idx * 4;
      const lc = 0.2126 * rgba[cIdx] + 0.7152 * rgba[cIdx + 1] + 0.0722 * rgba[cIdx + 2];
      // Compare against nearest non-masked clean neighbors at +-3px
      let bgSum = 0;
      let bgN = 0;
      const dirs: Array<[number, number]> = [
        [-3, 0],
        [3, 0],
        [0, -3],
        [0, 3],
      ];
      for (const [ox, oy] of dirs) {
        const nx = Math.max(0, Math.min(w - 1, x + ox));
        const ny = Math.max(0, Math.min(h - 1, y + oy));
        const nIdx = ny * w + nx;
        if (!combinedBinary[nIdx]) {
          const p = nIdx * 4;
          bgSum += 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
          bgN++;
        }
      }
      if (bgN > 0) {
        sum += Math.abs(lc - bgSum / bgN);
        count++;
      }
    }
  }
  return count > 0 ? sum / count : 0;
}

function sliceManualBrushToCrop(
  brush: ManualBrushMaskData | undefined,
  cropX: number,
  cropY: number,
  cropW: number,
  cropH: number
): ManualBrushMaskData | undefined {
  if (!brush) return undefined;
  const addMask = new Uint8Array(cropW * cropH);
  const eraseMask = new Uint8Array(cropW * cropH);
  let hasAny = false;
  for (let y = 0; y < cropH; y++) {
    const gy = cropY + y;
    if (gy < 0 || gy >= brush.height) continue;
    for (let x = 0; x < cropW; x++) {
      const gx = cropX + x;
      if (gx < 0 || gx >= brush.width) continue;
      const gi = gy * brush.width + gx;
      const li = y * cropW + x;
      if (brush.addMask[gi]) {
        addMask[li] = 1;
        hasAny = true;
      }
      if (brush.eraseMask[gi]) {
        eraseMask[li] = 1;
        hasAny = true;
      }
    }
  }
  return hasAny ? { width: cropW, height: cropH, addMask, eraseMask } : undefined;
}

function dilateBinaryLocal(src: Uint8Array, w: number, h: number, rad: number): Uint8Array {
  if (rad <= 0) return new Uint8Array(src);
  const out = new Uint8Array(src.length);
  const r2 = rad * rad + 0.5;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (src[y * w + x]) {
        out[y * w + x] = 1;
        continue;
      }
      let hit = false;
      for (let dy = -rad; dy <= rad && !hit; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= h) continue;
        for (let dx = -rad; dx <= rad; dx++) {
          if (dx * dx + dy * dy > r2) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= w) continue;
          if (src[ny * w + nx]) {
            hit = true;
            break;
          }
        }
      }
      if (hit) out[y * w + x] = 1;
    }
  }
  return out;
}

export interface VideoTemporalProcessorOptions {
  mediaWidth: number;
  mediaHeight: number;
  calibration: WatermarkCalibration;
  detection: WatermarkDetectionResult;
  temporalAnalysis?: VideoTemporalMeanAnalysis;
  trackDynamicCorner?: boolean;
  /** Optional async neural LaMa keyframe inpainter (works seamlessly in Worker via RPC or main thread) */
  inpaintKeyframe?: (
    patchRgba: Uint8ClampedArray,
    patchMask: Uint8Array,
    patchWidth: number,
    patchHeight: number
  ) => Promise<Uint8ClampedArray | null>;
}

export interface VideoTemporalFrameInput {
  frameIndex: number;
  readCropRgba: (x: number, y: number, w: number, h: number) => Uint8ClampedArray;
  writeCropRgba: (x: number, y: number, w: number, h: number, rgba: Uint8ClampedArray) => void;
  readFullFrameRgba?: () => Uint8ClampedArray;
}

export interface VideoTemporalFrameOutput {
  activeRegion: WatermarkRegion;
  flowConfidence: number;
  sceneCut: boolean;
  usedLamaKeyframe: boolean;
}

/**
 * Stateful V2 temporal video reconstructor uniting Method A continuous unblending,
 * Method B keyframed LaMa neural / exemplar repair, Method C surface-aware harmonization,
 * and scene-cut-gated Lucas-Kanade optical flow stabilization.
 */
export function createVideoTemporalProcessor(opts: VideoTemporalProcessorOptions) {
  const { mediaWidth, mediaHeight, calibration, detection, temporalAnalysis, trackDynamicCorner, inpaintKeyframe } =
    opts;

  const qualityMode: ReconstructionQualityMode = calibration.reconstructionQuality ?? 'high';
  const edgeRemovalPct = calibration.edgeRemoval ?? Math.max(65, Math.round(calibration.edgeDeringing * 100));
  const textureMatchingPct = calibration.textureMatching ?? 82;
  const maskExpansion = calibration.maskExpansion ?? (qualityMode === 'maximum' ? 3 : 2);

  const baseResolved = resolveMaskAndRegion(mediaWidth, mediaHeight, calibration, detection);
  let activeRegion: WatermarkRegion = temporalAnalysis?.refinedRegion ?? baseResolved.region;

  let cachedSurface: Exclude<BackgroundSurfaceType, 'auto'> =
    calibration.backgroundType && calibration.backgroundType !== 'auto'
      ? calibration.backgroundType
      : 'general';

  // Rolling temporal state on compact padded context box (~140x140 for a 64x64 mark)
  let prevCtxLuma: Float32Array | null = null;
  let prevRawCtxRgba: Uint8ClampedArray | null = null;
  let prevCleanCtxRgba: Uint8ClampedArray | null = null;
  let keyFrameIndex = -999;
  let keyCleanCtxRgba: Uint8ClampedArray | null = null;
  let prevRegionKey = `${activeRegion.x},${activeRegion.y},${activeRegion.width},${activeRegion.height}`;
  let motionAccumSinceKf = 0;

  const resetTemporalState = () => {
    prevCtxLuma = null;
    prevRawCtxRgba = null;
    prevCleanCtxRgba = null;
    keyCleanCtxRgba = null;
    keyFrameIndex = -999;
    motionAccumSinceKf = 0;
  };

  return {
    getActiveRegion: () => activeRegion,

    async processFrame(input: VideoTemporalFrameInput): Promise<VideoTemporalFrameOutput> {
      const { frameIndex, readCropRgba, writeCropRgba, readFullFrameRgba } = input;

      // Optional dynamic corner re-localization (e.g. Veo/Flow/Gemini corner switches)
      if (trackDynamicCorner && readFullFrameRgba && frameIndex % 24 === 0 && frameIndex > 0) {
        const fullRgba = readFullFrameRgba();
        const frameDet =
          detectOutlineWatermark(fullRgba, mediaWidth, mediaHeight) ??
          detectWatermark(fullRgba, mediaWidth, mediaHeight, calibration.variantId);
        if (
          frameDet &&
          frameDet.status === 'detected-validated' &&
          frameDet.confidence >= 0.62 &&
          Math.abs(frameDet.region.width - activeRegion.width) <= 8 &&
          Math.abs(frameDet.region.height - activeRegion.height) <= 8
        ) {
          const nextKey = `${frameDet.region.x},${frameDet.region.y},${frameDet.region.width},${frameDet.region.height}`;
          if (nextKey !== prevRegionKey) {
            activeRegion = frameDet.region;
            prevRegionKey = nextKey;
            resetTemporalState();
          }
        }
      }

      // Build padded compact context region (up to ~40px margin around watermark)
      const ctxPad = 40;
      const cx0 = Math.max(0, activeRegion.x - ctxPad);
      const cy0 = Math.max(0, activeRegion.y - ctxPad);
      const cx1 = Math.min(mediaWidth, activeRegion.x + activeRegion.width + ctxPad);
      const cy1 = Math.min(mediaHeight, activeRegion.y + activeRegion.height + ctxPad);
      const cw = cx1 - cx0;
      const ch = cy1 - cy0;

      const ctxRgba = readCropRgba(cx0, cy0, cw, ch);
      const localRegion: WatermarkRegion = {
        x: activeRegion.x - cx0,
        y: activeRegion.y - cy0,
        width: activeRegion.width,
        height: activeRegion.height,
      };

      const localCal: WatermarkCalibration = {
        ...calibration,
        anchor: 'custom',
        customRegion: localRegion,
        offsetX: 0,
        offsetY: 0,
        edgeRemoval: edgeRemovalPct,
        textureMatching: textureMatchingPct,
        maskExpansion,
        manualBrushMask: sliceManualBrushToCrop(calibration.manualBrushMask, cx0, cy0, cw, ch),
      };

      const localDet: WatermarkDetectionResult = {
        ...detection,
        region: localRegion,
        detectionMode: temporalAnalysis?.hasStrongOutline
          ? 'bipolar-outline'
          : detection.detectionMode,
      };

      const layers = buildWatermarkMaskLayers(ctxRgba, cw, ch, localCal, localDet);
      const roiReg = layers.region;
      const rw = roiReg.width;
      const rh = roiReg.height;
      const currLuma = buildPatchLuma(ctxRgba, cw, ch);

      // Expand ROI-local layer masks into full context-patch (cw x ch) index space
      const cropCombinedBinary = new Uint8Array(cw * ch);
      const cropActiveBinary = new Uint8Array(cw * ch);
      const cropActiveRoiBinary = new Uint8Array(rw * rh);
      const cropSoftMask = new Float32Array(cw * ch);
      const cropAaEdgeMask = new Float32Array(cw * ch);
      const cropMainMask = new Float32Array(cw * ch);
      const cropAlphaMap = new Float32Array(cw * ch);
      const cropLogoR = new Float32Array(cw * ch);
      const cropLogoG = new Float32Array(cw * ch);
      const cropLogoB = new Float32Array(cw * ch);

      for (let ly = 0; ly < rh; ly++) {
        const gy = roiReg.y + ly;
        if (gy < 0 || gy >= ch) continue;
        for (let lx = 0; lx < rw; lx++) {
          const gx = roiReg.x + lx;
          if (gx < 0 || gx >= cw) continue;
          const li = ly * rw + lx;
          const ci = gy * cw + gx;
          cropCombinedBinary[ci] = layers.combinedBinary[li];
          cropSoftMask[ci] = layers.combinedSoft[li];
          cropAaEdgeMask[ci] = layers.aaEdgeMask[li];
          cropMainMask[ci] = layers.mainMask[li];
          cropAlphaMap[ci] = layers.alphaMap[li];
          cropLogoR[ci] = layers.logoR[li];
          cropLogoG[ci] = layers.logoG[li];
          cropLogoB[ci] = layers.logoB[li];
          const isActive =
            layers.combinedBinary[li] === 1 ||
            layers.alphaMap[li] >= 0.008 ||
            layers.mainMask[li] >= 0.08 ||
            layers.aaEdgeMask[li] >= 0.15;
          if (isActive) {
            cropActiveBinary[ci] = 1;
            cropActiveRoiBinary[li] = 1;
          }
        }
      }

      // Mask expanded perimeter used strictly for scene-cut + optical flow estimation on clean surround
      const flowExclude = dilateBinaryLocal(cropActiveBinary, cw, ch, 3);

      let flow: OpticalFlowEstimate = {
        dx: 0,
        dy: 0,
        fbErr: 0,
        warpedMad: 0,
        unmaskedMad: 0,
        corr: 1,
        meanDeltaR: 0,
        meanDeltaG: 0,
        meanDeltaB: 0,
        flowConfidence: 0,
        sceneCut: frameIndex === 0,
      };

      if (prevCtxLuma && prevRawCtxRgba && prevCleanCtxRgba) {
        flow = estimateMaskedOpticalFlow(
          prevCtxLuma,
          currLuma,
          prevRawCtxRgba,
          ctxRgba,
          flowExclude,
          cw,
          ch
        );
        if (flow.sceneCut) {
          resetTemporalState();
        } else {
          motionAccumSinceKf += Math.hypot(flow.dx, flow.dy);
        }
      }

      if (frameIndex === 0 || flow.sceneCut) {
        cachedSurface =
          calibration.backgroundType && calibration.backgroundType !== 'auto'
            ? calibration.backgroundType
            : classifySurroundingBackground(ctxRgba, cw, ch, roiReg, cropActiveRoiBinary);
      }

      // 1. Spatial Reconstruction: Method A + H.264 4:2:0 perimeter cleanup
      const spatialRgba = new Uint8ClampedArray(ctxRgba);

      const pureOutlineOrStamp =
        layers.detectionMode === 'bipolar-outline' ||
        layers.detectionMode === 'opaque-stamp' ||
        Boolean(localCal.manualBrushMask);

      const opaqueHole = new Uint8Array(cw * ch);
      const workBuf = new Float32Array(cw * ch * 3);
      for (let i = 0; i < cw * ch; i++) {
        const s = i * 4;
        const b = i * 3;
        workBuf[b] = spatialRgba[s];
        workBuf[b + 1] = spatialRgba[s + 1];
        workBuf[b + 2] = spatialRgba[s + 2];
      }

      if (!pureOutlineOrStamp) {
        const srgbToLin = (u: number) => {
          const n = u / 255;
          return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
        };
        const linToSrgb = (l: number) => {
          const c = Math.max(0, Math.min(1, l));
          const n = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
          return n * 255;
        };

        for (let ly = 0; ly < rh; ly++) {
          const y = roiReg.y + ly;
          if (y < 0 || y >= ch) continue;
          for (let lx = 0; lx < rw; lx++) {
            const x = roiReg.x + lx;
            if (x < 0 || x >= cw) continue;
            const ci = y * cw + x;
            // cropAlphaMap already includes calibration.alphaGain from buildWatermarkMaskLayers
            const effA = cropAlphaMap[ci];
            if (effA < 0.008) continue;
            if (effA >= calibration.maxAlphaClamp) {
              opaqueHole[ci] = 1;
              continue;
            }
            const safeA = Math.min(0.95, effA);
            const invOneMinusA = 1 / (1 - safeA);
            const b = ci * 3;
            const s = ci * 4;
            if (calibration.blendingSpace === 'linear') {
              const r = linToSrgb((srgbToLin(spatialRgba[s]) - safeA * srgbToLin(cropLogoR[ci])) * invOneMinusA);
              const g = linToSrgb((srgbToLin(spatialRgba[s + 1]) - safeA * srgbToLin(cropLogoG[ci])) * invOneMinusA);
              const bl = linToSrgb((srgbToLin(spatialRgba[s + 2]) - safeA * srgbToLin(cropLogoB[ci])) * invOneMinusA);
              workBuf[b] = clampFloat(r, 0, 255);
              workBuf[b + 1] = clampFloat(g, 0, 255);
              workBuf[b + 2] = clampFloat(bl, 0, 255);
            } else {
              workBuf[b] = clampFloat((spatialRgba[s] - safeA * cropLogoR[ci]) * invOneMinusA, 0, 255);
              workBuf[b + 1] = clampFloat((spatialRgba[s + 1] - safeA * cropLogoG[ci]) * invOneMinusA, 0, 255);
              workBuf[b + 2] = clampFloat((spatialRgba[s + 2] - safeA * cropLogoB[ci]) * invOneMinusA, 0, 255);
            }
          }
        }

        // H.264 4:2:0 contour ring widening aligned precisely with active sparkle geometry
        if (detection.selectedVariant !== 'flow-veo-wordmark' && edgeRemovalPct > 15) {
          const rx = localRegion.width * 0.5;
          const ry = localRegion.height * 0.5;
          const scx = localRegion.x + rx;
          const scy = localRegion.y + ry;
          const tbl = buildSparkleCurveTable(
            rx,
            ry,
            baseResolved.profile.qScale ?? 0.225,
            baseResolved.profile.rpRatio ?? 0.045
          );
          const sdMap = new Float32Array(cw * ch);
          for (let y = 0; y < ch; y++) {
            for (let x = 0; x < cw; x++) {
              sdMap[y * cw + x] = sparkleSignedDistanceWithTable(
                x + 0.5,
                y + 0.5,
                scx,
                scy,
                tbl
              );
            }
          }
          refineBoundaryContinuity(workBuf, cw, ch, sdMap, opaqueHole);
        }

        for (let i = 0; i < cw * ch; i++) {
          if (cropActiveBinary[i] || cropAlphaMap[i] >= 0.005 || cropSoftMask[i] > 0.01) {
            const b = i * 3;
            const s = i * 4;
            spatialRgba[s] = clampByte(workBuf[b]);
            spatialRgba[s + 1] = clampByte(workBuf[b + 1]);
            spatialRgba[s + 2] = clampByte(workBuf[b + 2]);
          }
        }
      }

      // Check contour bipolar residual before & after Method A:
      // only escalate to neural/exemplar when an outline halo genuinely remains relative to the pre-removal contour.
      const preMethodARing = !pureOutlineOrStamp
        ? measureContourRingEnergy(ctxRgba, cw, ch, cropAaEdgeMask, cropActiveBinary)
        : 0;
      const postMethodARing = measureContourRingEnergy(
        spatialRgba,
        cw,
        ch,
        cropAaEdgeMask,
        cropActiveBinary
      );
      const ringResidualRatio =
        preMethodARing > 4 ? postMethodARing / preMethodARing : 1;
      const outlineResidualHigh =
        postMethodARing > 15.5 && ringResidualRatio > 0.52;
      const needsNeuralOrExemplar =
        pureOutlineOrStamp ||
        outlineResidualHigh ||
        opaqueHole.some((v) => v === 1);

      // Build both crop-space (cw x ch) and ROI-space (rw x rh) Method-B inpaint masks
      const neuralCropMask = new Uint8Array(cw * ch);
      const neuralRoiMask = new Uint8Array(rw * rh);
      let hasNeuralPixels = false;
      for (let ly = 0; ly < rh; ly++) {
        const y = roiReg.y + ly;
        if (y < 0 || y >= ch) continue;
        for (let lx = 0; lx < rw; lx++) {
          const x = roiReg.x + lx;
          if (x < 0 || x >= cw) continue;
          const ci = y * cw + x;
          const li = ly * rw + lx;
          if (
            cropActiveBinary[ci] &&
            (pureOutlineOrStamp ||
              opaqueHole[ci] ||
              (outlineResidualHigh && cropAaEdgeMask[ci] >= 0.2) ||
              (outlineResidualHigh && postMethodARing > 20 && cropMainMask[ci] >= 0.25))
          ) {
            neuralCropMask[ci] = 1;
            neuralRoiMask[li] = 1;
            hasNeuralPixels = true;
          }
        }
      }

      let candidateRgba: Uint8ClampedArray = spatialRgba;
      let usedLamaKeyframe = false;

      // 2. Method B Keyframed LaMa ONNX or fast directional texture synthesis
      const kfMaxInterval = qualityMode === 'maximum' ? 24 : 45;
      const kfMotionLimit = Math.max(24, Math.round(cw * 0.35));
      const shouldRunLamaKeyframe =
        Boolean(inpaintKeyframe) &&
        qualityMode !== 'standard' &&
        hasNeuralPixels &&
        needsNeuralOrExemplar &&
        (frameIndex === 0 ||
          flow.sceneCut ||
          keyCleanCtxRgba === null ||
          frameIndex - keyFrameIndex >= kfMaxInterval ||
          motionAccumSinceKf > kfMotionLimit);

      if (shouldRunLamaKeyframe && inpaintKeyframe) {
        // Supply an expanded context window up to 256x256 around ROI for strong LaMa background awareness
        const kPad = Math.max(ctxPad, Math.min(96, Math.round(Math.max(activeRegion.width, activeRegion.height) * 1.15)));
        const kx0 = Math.max(0, activeRegion.x - kPad);
        const ky0 = Math.max(0, activeRegion.y - kPad);
        const kx1 = Math.min(mediaWidth, activeRegion.x + activeRegion.width + kPad);
        const ky1 = Math.min(mediaHeight, activeRegion.y + activeRegion.height + kPad);
        const kw = kx1 - kx0;
        const kh = ky1 - ky0;

        const kRgba = readCropRgba(kx0, ky0, kw, kh);
        if (!pureOutlineOrStamp && !outlineResidualHigh) {
          for (let y = 0; y < ch; y++) {
            const ky = cy0 + y - ky0;
            for (let x = 0; x < cw; x++) {
              const kx = cx0 + x - kx0;
              if (kx < 0 || ky < 0 || kx >= kw || ky >= kh) continue;
              const ki = (ky * kw + kx) * 4;
              const ci = (y * cw + x) * 4;
              kRgba[ki] = spatialRgba[ci];
              kRgba[ki + 1] = spatialRgba[ci + 1];
              kRgba[ki + 2] = spatialRgba[ci + 2];
            }
          }
        }

        const kMask = new Uint8Array(kw * kh);
        for (let y = 0; y < ch; y++) {
          const ky = cy0 + y - ky0;
          if (ky < 0 || ky >= kh) continue;
          for (let x = 0; x < cw; x++) {
            const kx = cx0 + x - kx0;
            if (kx < 0 || kx >= kw) continue;
            if (neuralCropMask[y * cw + x]) {
              kMask[ky * kw + kx] = 1;
            }
          }
        }

        const lamaResult = await inpaintKeyframe(kRgba, kMask, kw, kh);
        if (lamaResult && lamaResult.length === kRgba.length) {
          const extracted = new Uint8ClampedArray(ctxRgba);
          for (let y = 0; y < ch; y++) {
            const ky = cy0 + y - ky0;
            for (let x = 0; x < cw; x++) {
              const kx = cx0 + x - kx0;
              const ci = y * cw + x;
              if (neuralCropMask[ci] && kx >= 0 && ky >= 0 && kx < kw && ky < kh) {
                const ki = (ky * kw + kx) * 4;
                const s = ci * 4;
                extracted[s] = lamaResult[ki];
                extracted[s + 1] = lamaResult[ki + 1];
                extracted[s + 2] = lamaResult[ki + 2];
              } else {
                const s = ci * 4;
                extracted[s] = spatialRgba[s];
                extracted[s + 1] = spatialRgba[s + 1];
                extracted[s + 2] = spatialRgba[s + 2];
              }
            }
          }
          candidateRgba = harmonizeInpaintedRegion(
            pureOutlineOrStamp ? ctxRgba : spatialRgba,
            extracted,
            cw,
            ch,
            roiReg,
            neuralRoiMask,
            cachedSurface,
            textureMatchingPct,
            true
          );
          keyCleanCtxRgba = new Uint8ClampedArray(candidateRgba);
          keyFrameIndex = frameIndex;
          motionAccumSinceKf = 0;
          usedLamaKeyframe = true;
        }
      }

      if (!usedLamaKeyframe && needsNeuralOrExemplar && hasNeuralPixels) {
        // Fast structure-exemplar spatial reconstruction when between LaMa keyframes or in Standard mode
        const exWork = new Float32Array(cw * ch * 3);
        const exKnown = new Uint8Array(cw * ch);
        for (let i = 0; i < cw * ch; i++) {
          const s = i * 4;
          const b = i * 3;
          exWork[b] = spatialRgba[s];
          exWork[b + 1] = spatialRgba[s + 1];
          exWork[b + 2] = spatialRgba[s + 2];
          exKnown[i] = neuralCropMask[i] ? 0 : 1;
        }
        synthesizeOpaqueHoleTexture(exWork, cw, ch, exKnown, neuralCropMask);
        const exOut = new Uint8ClampedArray(spatialRgba);
        for (let i = 0; i < cw * ch; i++) {
          if (neuralCropMask[i]) {
            const b = i * 3;
            const s = i * 4;
            exOut[s] = clampByte(exWork[b]);
            exOut[s + 1] = clampByte(exWork[b + 1]);
            exOut[s + 2] = clampByte(exWork[b + 2]);
          }
        }
        candidateRgba = harmonizeInpaintedRegion(
          pureOutlineOrStamp ? ctxRgba : spatialRgba,
          exOut,
          cw,
          ch,
          roiReg,
          neuralRoiMask,
          cachedSurface,
          textureMatchingPct
        );
      }

      // 3. Optical-Flow Temporal Consistency Blending (motion-compensated warp of previous clean patch)
      let finalPatchRgba = candidateRgba;
      const shouldFlowStabilize =
        !flow.sceneCut &&
        prevCleanCtxRgba !== null &&
        flow.flowConfidence > 0.42 &&
        !usedLamaKeyframe &&
        (needsNeuralOrExemplar || flow.flowConfidence > 0.72);
      if (shouldFlowStabilize && prevCleanCtxRgba) {
        const warped = new Uint8ClampedArray(candidateRgba);
        const rgbSample: [number, number, number] = [0, 0, 0];
        const temporalCropMask = hasNeuralPixels ? neuralCropMask : cropActiveBinary;
        const temporalRoiMask = hasNeuralPixels ? neuralRoiMask : cropActiveRoiBinary;

        for (let y = 0; y < ch; y++) {
          for (let x = 0; x < cw; x++) {
            const idx = y * cw + x;
            if (!temporalCropMask[idx]) continue;
            const sx = x - flow.dx;
            const sy = y - flow.dy;
            if (sx < 1 || sy < 1 || sx >= cw - 2 || sy >= ch - 2) continue;

            sampleRgbaBilinearInto(prevCleanCtxRgba, cw, ch, sx, sy, rgbSample);
            const wr = clampFloat(rgbSample[0] + flow.meanDeltaR, 0, 255);
            const wg = clampFloat(rgbSample[1] + flow.meanDeltaG, 0, 255);
            const wb = clampFloat(rgbSample[2] + flow.meanDeltaB, 0, 255);

            // Strongly anchor synthesized holes (LaMa/exemplar) to warped prior frame; keep lighter damping on Method A
            const isInpaintedPixel = Boolean(neuralCropMask[idx] || opaqueHole[idx] || pureOutlineOrStamp);
            const baseFlow = isInpaintedPixel
              ? keyCleanCtxRgba !== null
                ? 0.84
                : 0.62
              : 0.22;
            const flowWeight = baseFlow * flow.flowConfidence;

            const p = idx * 4;
            warped[p] = clampByte(wr * flowWeight + candidateRgba[p] * (1 - flowWeight));
            warped[p + 1] = clampByte(wg * flowWeight + candidateRgba[p + 1] * (1 - flowWeight));
            warped[p + 2] = clampByte(wb * flowWeight + candidateRgba[p + 2] * (1 - flowWeight));
          }
        }

        finalPatchRgba = harmonizeInpaintedRegion(
          pureOutlineOrStamp ? ctxRgba : spatialRgba,
          warped,
          cw,
          ch,
          roiReg,
          temporalRoiMask,
          cachedSurface,
          textureMatchingPct
        );
      }

      // Commit 100% on Method-A recovered pixels, contour ring repairs, & core holes (never diluting recovered pixels
      // back into watermarked source), while gently feathering only outer fringe AA pixels outside the mask.
      const committed = new Uint8ClampedArray(ctxRgba);
      for (let i = 0; i < cw * ch; i++) {
        const isMethodARecovered =
          !pureOutlineOrStamp &&
          !opaqueHole[i] &&
          (cropAlphaMap[i] >= 0.008 || cropAaEdgeMask[i] >= 0.15);
        const wCommit =
          cropCombinedBinary[i] || isMethodARecovered || cropMainMask[i] >= 0.35
            ? 1.0
            : cropSoftMask[i];
        if (wCommit <= 0) continue;
        const p = i * 4;
        if (wCommit >= 0.995) {
          committed[p] = finalPatchRgba[p];
          committed[p + 1] = finalPatchRgba[p + 1];
          committed[p + 2] = finalPatchRgba[p + 2];
        } else {
          committed[p] = clampByte(finalPatchRgba[p] * wCommit + ctxRgba[p] * (1 - wCommit));
          committed[p + 1] = clampByte(finalPatchRgba[p + 1] * wCommit + ctxRgba[p + 1] * (1 - wCommit));
          committed[p + 2] = clampByte(finalPatchRgba[p + 2] * wCommit + ctxRgba[p + 2] * (1 - wCommit));
        }
      }

      writeCropRgba(cx0, cy0, cw, ch, committed);

      // Persist clean reconstructed state & raw perimeter state for next frame optical flow
      prevCtxLuma = currLuma;
      prevRawCtxRgba = new Uint8ClampedArray(ctxRgba);
      prevCleanCtxRgba = new Uint8ClampedArray(committed);

      return {
        activeRegion,
        flowConfidence: Number(flow.flowConfidence.toFixed(3)),
        sceneCut: flow.sceneCut,
        usedLamaKeyframe,
      };
    },
  };
}
