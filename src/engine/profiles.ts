import type {
  ConcreteWatermarkVariantId,
  WatermarkAnchorCorner,
  WatermarkMaskData,
  WatermarkPatternProfile,
  WatermarkRegion,
} from './types';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function distToSegment(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const vx = bx - ax;
  const vy = by - ay;
  const wx = px - ax;
  const wy = py - ay;
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 0 ? clamp01((wx * vx + wy * vy) / lenSq) : 0;
  const dx = px - (ax + t * vx);
  const dy = py - (ay + t * vy);
  return Math.hypot(dx, dy);
}

export interface SparkleCurveTable {
  xs: Float64Array;
  ys: Float64Array;
  steps: number;
  rp: number;
  rx: number;
  ry: number;
}

/**
 * Builds a symmetric quadrant Bezier polyline lookup table for rounded-tip 4-point sparkles.
 */
export function buildSparkleCurveTable(
  rx: number,
  ry: number,
  qScale = 0.225,
  rpRatio = 0.046
): SparkleCurveTable {
  const rp = rpRatio * Math.min(rx, ry);
  const bx = Math.max(0.5, rx - rp);
  const by = Math.max(0.5, ry - rp);
  const qx = bx * qScale;
  const qy = by * qScale;
  const steps = 28;
  const xs = new Float64Array(steps + 1);
  const ys = new Float64Array(steps + 1);
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    const mt = 1 - t;
    xs[s] = 2 * mt * t * qx + t * t * bx;
    ys[s] = mt * mt * by + 2 * mt * t * qy;
  }
  return { xs, ys, steps, rp, rx, ry };
}

/**
 * Signed distance in pixels to a rounded-tip 4-point sparkle contour centered at (cx, cy).
 */
export function sparkleSignedDistanceWithTable(
  px: number,
  py: number,
  cx: number,
  cy: number,
  table: SparkleCurveTable
): number {
  const ax = Math.abs(px - cx);
  const ay = Math.abs(py - cy);
  if (ax > table.rx + 4 || ay > table.ry + 4) {
    return Math.hypot(Math.max(0, ax - table.rx), Math.max(0, ay - table.ry)) + 2;
  }

  const { xs, ys, steps, rp } = table;
  let minD2 = Infinity;
  let inside = false;
  let x0 = xs[0];
  let y0 = ys[0];

  for (let s = 1; s <= steps; s++) {
    const x1 = xs[s];
    const y1 = ys[s];
    const vx = x1 - x0;
    const vy = y1 - y0;
    const l2 = vx * vx + vy * vy;
    const proj =
      l2 > 0 ? Math.max(0, Math.min(1, ((ax - x0) * vx + (ay - y0) * vy) / l2)) : 0;
    const dx = ax - (x0 + proj * vx);
    const dy = ay - (y0 + proj * vy);
    const d2 = dx * dx + dy * dy;
    if (d2 < minD2) minD2 = d2;

    if ((x0 <= ax && x1 > ax) || (x1 <= ax && x0 > ax)) {
      const yInt = y0 + ((ax - x0) / (x1 - x0)) * (y1 - y0);
      if (ay < yInt) inside = !inside;
    }
    x0 = x1;
    y0 = y1;
  }

  return (inside ? -Math.sqrt(minD2) : Math.sqrt(minD2)) - rp;
}

export interface SubpixelSparkleMaskOptions {
  width: number;
  height: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  peakAlpha: number;
  shadowAlpha?: number;
  qScale?: number;
  rpRatio?: number;
  aaWidth?: number;
}

/**
 * Generates an anti-aliased 4-point Omni / Gemini sparkle mask with continuous
 * fractional center/radius/curvature/tip-cap controls using 4x4 subpixel supersampling.
 */
export function buildSubpixelSparkleMask(
  opts: SubpixelSparkleMaskOptions
): WatermarkMaskData {
  const {
    width,
    height,
    cx,
    cy,
    rx,
    ry,
    peakAlpha,
    shadowAlpha = 0,
    qScale = 0.225,
    rpRatio = 0.046,
    aaWidth = 1.15,
  } = opts;
  const total = width * height;
  const alpha = new Float32Array(total);
  const logoR = new Float32Array(total);
  const logoG = new Float32Array(total);
  const logoB = new Float32Array(total);

  const fgTable = buildSparkleCurveTable(rx, ry, qScale, rpRatio);
  const shTable =
    shadowAlpha > 0
      ? buildSparkleCurveTable(rx * 1.02, ry * 1.02, qScale, rpRatio)
      : null;

  const subSamples = 4;
  const invSub = 1 / subSamples;
  const halfAA = aaWidth * 0.5;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cDistPx = sparkleSignedDistanceWithTable(x + 0.5, y + 0.5, cx, cy, fgTable);

      let fg: number;
      let sh = 0;

      if (cDistPx < -halfAA - 1.2 && shadowAlpha === 0) {
        fg = 1;
      } else if (cDistPx > halfAA + 1.6 && shadowAlpha === 0) {
        fg = 0;
      } else {
        let fgAccum = 0;
        let shAccum = 0;

        for (let sy = 0; sy < subSamples; sy++) {
          for (let sx = 0; sx < subSamples; sx++) {
            const px = x + (sx + 0.5) * invSub;
            const py = y + (sy + 0.5) * invSub;

            const distPx = sparkleSignedDistanceWithTable(px, py, cx, cy, fgTable);
            fgAccum += 1 - smoothstep(-halfAA, halfAA, distPx);

            if (shTable) {
              const sDistPx = sparkleSignedDistanceWithTable(
                px - 1.1,
                py - 1.4,
                cx,
                cy,
                shTable
              );
              shAccum += 1 - smoothstep(-1.2, 2.2, sDistPx);
            }
          }
        }

        const normCount = subSamples * subSamples;
        fg = fgAccum / normCount;
        sh = shadowAlpha > 0 ? (shAccum / normCount) * (1 - fg) : 0;
      }

      const fgAlpha = fg * peakAlpha;
      const shAlpha = sh * shadowAlpha;
      const combinedAlpha = fgAlpha + shAlpha;

      const idx = y * width + x;
      alpha[idx] = combinedAlpha;
      if (combinedAlpha > 1e-5) {
        const whiteRatio = fgAlpha / combinedAlpha;
        const val = 255 * whiteRatio;
        logoR[idx] = val;
        logoG[idx] = val;
        logoB[idx] = val;
      } else {
        logoR[idx] = 255;
        logoG[idx] = 255;
        logoB[idx] = 255;
      }
    }
  }

  return { width, height, alpha, logoR, logoG, logoB };
}

function buildSparkleMask(
  width: number,
  height: number,
  peakAlpha: number,
  shadowAlpha: number,
  qScale = 0.225,
  rpRatio = 0.046,
  aaWidth = 1.15
): WatermarkMaskData {
  return buildSubpixelSparkleMask({
    width,
    height,
    cx: width * 0.5,
    cy: height * 0.5,
    rx: width * 0.5,
    ry: height * 0.5,
    peakAlpha,
    shadowAlpha,
    qScale,
    rpRatio,
    aaWidth,
  });
}

/**
 * Generates an anti-aliased "Veo" geometric wordmark alpha mask using analytic SDFs.
 */
function buildVeoWordmarkMask(
  width: number,
  height: number,
  peakAlpha: number,
  shadowAlpha: number
): WatermarkMaskData {
  const total = width * height;
  const alpha = new Float32Array(total);
  const logoR = new Float32Array(total);
  const logoG = new Float32Array(total);
  const logoB = new Float32Array(total);

  const subSamples = 4;
  const invSub = 1 / subSamples;
  const stroke = 0.058;

  const evalVeoSdf = (nx: number, ny: number): number => {
    const dV1 = distToSegment(nx, ny, 0.12, 0.22, 0.24, 0.78) - stroke;
    const dV2 = distToSegment(nx, ny, 0.36, 0.22, 0.24, 0.78) - stroke;
    const dV = Math.min(dV1, dV2);

    const ex = (nx - 0.55) / 0.145;
    const ey = (ny - 0.56) / 0.22;
    const eRad = Math.hypot(ex, ey);
    const eRing = (Math.abs(eRad - 0.78) - 0.22) * 0.145;
    const angle = Math.atan2(ey, ex);
    const inCutout = angle > 0.12 && angle < 0.92 && nx > 0.55 && ny > 0.56;
    const eRingClipped = inCutout ? 0.12 : eRing;
    const eBar = distToSegment(nx, ny, 0.44, 0.55, 0.66, 0.55) - stroke * 0.78;
    const dE = Math.min(eRingClipped, eBar);

    const ox = (nx - 0.83) / 0.145;
    const oy = (ny - 0.56) / 0.22;
    const oRad = Math.hypot(ox, oy);
    const dO = (Math.abs(oRad - 0.78) - 0.22) * 0.145;

    return Math.min(dV, dE, dO);
  };

  const pixelScale = Math.min(width, height);
  const aaNormalized = Math.max(0.012, 1.15 / pixelScale);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const cnx = (x + 0.5) / width;
      const cny = (y + 0.5) / height;
      const dCenter = evalVeoSdf(cnx, cny);

      let fg: number;
      let sh = 0;

      if (dCenter < -aaNormalized * 3 && shadowAlpha === 0) {
        fg = 1;
      } else if (dCenter > aaNormalized * 4.5) {
        fg = 0;
      } else {
        let fgAccum = 0;
        let shAccum = 0;

        for (let sy = 0; sy < subSamples; sy++) {
          for (let sx = 0; sx < subSamples; sx++) {
            const nx = (x + (sx + 0.5) * invSub) / width;
            const ny = (y + (sy + 0.5) * invSub) / height;

            const dFg = evalVeoSdf(nx, ny);
            fgAccum += 1 - smoothstep(-aaNormalized, aaNormalized, dFg);

            if (shadowAlpha > 0) {
              const dSh = evalVeoSdf(nx - 0.014, ny - 0.028);
              shAccum += 1 - smoothstep(-aaNormalized * 1.6, aaNormalized * 2.5, dSh);
            }
          }
        }

        const normCount = subSamples * subSamples;
        fg = fgAccum / normCount;
        sh = shadowAlpha > 0 ? (shAccum / normCount) * (1 - fg) : 0;
      }

      const fgAlpha = fg * peakAlpha;
      const shAlpha = sh * shadowAlpha;
      const combinedAlpha = fgAlpha + shAlpha;

      const idx = y * width + x;
      alpha[idx] = combinedAlpha;
      if (combinedAlpha > 1e-5) {
        const whiteRatio = fgAlpha / combinedAlpha;
        const val = 255 * whiteRatio;
        logoR[idx] = val;
        logoG[idx] = val;
        logoB[idx] = val;
      } else {
        logoR[idx] = 255;
        logoG[idx] = 255;
        logoB[idx] = 255;
      }
    }
  }

  return { width, height, alpha, logoR, logoG, logoB };
}

export const WATERMARK_PROFILES: Record<ConcreteWatermarkVariantId, WatermarkPatternProfile> = {
  'flow-omni-sparkle-48': {
    id: 'flow-omni-sparkle-48',
    name: 'Google Flow Omni Sparkle (Standard 48px)',
    shortName: 'Omni Sparkle 48',
    family: 'omni',
    description:
      'Standard 48x48 semi-transparent 4-point Omni sparkle mark anchored near the bottom-right corner on media up to 1024px.',
    defaultWidth: 48,
    defaultHeight: 48,
    defaultMarginX: 32,
    defaultMarginY: 32,
    baseAlpha: 0.52,
    shadowAlpha: 0,
    qScale: 0.225,
    rpRatio: 0.046,
    aaWidth: 1.15,
    supportedCorners: ['bottom-right', 'bottom-left'],
    buildMask: (w, h) => buildSparkleMask(w, h, 0.52, 0, 0.225, 0.046, 1.15),
    recommendedForSize: (mw, mh) => (mw <= 1024 || mh <= 1024 ? 0.95 : 0.4),
  },
  'flow-omni-sparkle-96': {
    id: 'flow-omni-sparkle-96',
    name: 'Google Flow Omni Sparkle (Hi-Res 96px)',
    shortName: 'Omni Sparkle 96',
    family: 'omni',
    description:
      'High-resolution 96x96 4-point Omni sparkle overlay (and proportional scaled variants) on large generated images.',
    defaultWidth: 96,
    defaultHeight: 96,
    defaultMarginX: 64,
    defaultMarginY: 64,
    baseAlpha: 0.52,
    shadowAlpha: 0,
    qScale: 0.225,
    rpRatio: 0.046,
    aaWidth: 1.15,
    supportedCorners: ['bottom-right', 'bottom-left'],
    buildMask: (w, h) => buildSparkleMask(w, h, 0.52, 0, 0.225, 0.046, 1.15),
    recommendedForSize: (mw, mh) => (mw > 1024 && mh > 1024 ? 1.0 : 0.45),
  },
  'flow-omni-video-sparkle': {
    id: 'flow-omni-video-sparkle',
    name: 'Google Flow Omni Video Sparkle (Proportional)',
    shortName: 'Omni Video Sparkle',
    family: 'omni',
    description:
      'Proportional Google Flow video sparkle scaled at 1/15 of the short edge (48px on 720p, 72px on 1080p) with 2x corner margin.',
    defaultWidth: 72,
    defaultHeight: 72,
    defaultMarginX: 144,
    defaultMarginY: 144,
    baseAlpha: 0.5,
    shadowAlpha: 0,
    qScale: 0.26,
    rpRatio: 0.018,
    aaWidth: 1.2,
    supportedCorners: ['bottom-right', 'bottom-left'],
    buildMask: (w, h) => buildSparkleMask(w, h, 0.5, 0, 0.26, 0.018, 1.2),
    recommendedForSize: (mw, mh) => {
      const ratio = Math.max(mw, mh) / Math.max(1, Math.min(mw, mh));
      return ratio >= 1.5 ? 1.0 : 0.6;
    },
  },
  'flow-omni-flash-compact': {
    id: 'flow-omni-flash-compact',
    name: 'Google Flow Omni Flash (Compact Stamp)',
    shortName: 'Omni Flash Stamp',
    family: 'omni-flash',
    description:
      'Compact half-scale corner sparkle stamp with subtle perimeter shadow used in newer Omni Flash pipelines.',
    defaultWidth: 32,
    defaultHeight: 32,
    defaultMarginX: 24,
    defaultMarginY: 24,
    baseAlpha: 0.58,
    shadowAlpha: 0.12,
    qScale: 0.23,
    rpRatio: 0.04,
    aaWidth: 1.15,
    supportedCorners: ['bottom-right', 'bottom-left', 'top-right'],
    buildMask: (w, h) => buildSparkleMask(w, h, 0.58, 0.12, 0.23, 0.04, 1.15),
    recommendedForSize: () => 0.7,
  },
  'flow-veo-wordmark': {
    id: 'flow-veo-wordmark',
    name: 'Google Flow / Veo Wordmark',
    shortName: 'Veo Wordmark',
    family: 'veo',
    description:
      'Semi-transparent "Veo" wordmark stamp appearing in bottom or corner safe margins across Flow/Veo clips.',
    defaultWidth: 108,
    defaultHeight: 40,
    defaultMarginX: 28,
    defaultMarginY: 24,
    baseAlpha: 0.55,
    shadowAlpha: 0.14,
    supportedCorners: ['bottom-right', 'bottom-left', 'top-right', 'top-left'],
    buildMask: (w, h) => buildVeoWordmarkMask(w, h, 0.55, 0.14),
    recommendedForSize: () => 0.75,
  },
  'custom-calibrated': {
    id: 'custom-calibrated',
    name: 'Custom Calibrated Profile',
    shortName: 'Custom Profile',
    family: 'custom',
    description:
      'User-calibrated corner offset, scale, alpha gain, and optional custom width/height region.',
    defaultWidth: 72,
    defaultHeight: 72,
    defaultMarginX: 64,
    defaultMarginY: 64,
    baseAlpha: 0.52,
    shadowAlpha: 0,
    qScale: 0.225,
    rpRatio: 0.046,
    aaWidth: 1.15,
    supportedCorners: ['bottom-right', 'bottom-left', 'top-right', 'top-left', 'custom'],
    buildMask: (w, h) => buildSparkleMask(w, h, 0.52, 0, 0.225, 0.046, 1.15),
    recommendedForSize: () => 0.5,
  },
};

export const PROFILE_LIST: WatermarkPatternProfile[] = Object.values(WATERMARK_PROFILES);

export function computeProportionalVideoSpec(mediaWidth: number, mediaHeight: number): {
  size: number;
  margin: number;
} {
  const shortEdge = Math.min(mediaWidth, mediaHeight);
  const size = Math.max(24, Math.round(shortEdge / 15));
  const margin = Math.max(24, size * 2);
  return { size, margin };
}

export function computeCornerRegion(
  mediaWidth: number,
  mediaHeight: number,
  profile: WatermarkPatternProfile,
  corner: WatermarkAnchorCorner,
  scale: number,
  offsetX = 0,
  offsetY = 0,
  customRegion?: WatermarkRegion
): WatermarkRegion {
  if (corner === 'custom' && customRegion) {
    return {
      x: Math.max(0, Math.min(mediaWidth - 4, Math.round(customRegion.x))),
      y: Math.max(0, Math.min(mediaHeight - 4, Math.round(customRegion.y))),
      width: Math.max(8, Math.min(mediaWidth, Math.round(customRegion.width))),
      height: Math.max(8, Math.min(mediaHeight, Math.round(customRegion.height))),
    };
  }

  let baseW = profile.defaultWidth;
  let baseH = profile.defaultHeight;
  let baseMX = profile.defaultMarginX;
  let baseMY = profile.defaultMarginY;

  if (profile.id === 'flow-omni-video-sparkle') {
    const spec = computeProportionalVideoSpec(mediaWidth, mediaHeight);
    baseW = spec.size;
    baseH = spec.size;
    baseMX = spec.margin;
    baseMY = spec.margin;
  }

  const w = Math.max(8, Math.round(baseW * scale));
  const h = Math.max(8, Math.round(baseH * scale));
  const mx = Math.round(baseMX * scale);
  const my = Math.round(baseMY * scale);

  let baseX = mediaWidth - mx - w;
  let baseY = mediaHeight - my - h;

  if (corner === 'bottom-left') {
    baseX = mx;
    baseY = mediaHeight - my - h;
  } else if (corner === 'top-right') {
    baseX = mediaWidth - mx - w;
    baseY = my;
  } else if (corner === 'top-left') {
    baseX = mx;
    baseY = my;
  }

  const x = Math.max(0, Math.min(mediaWidth - w, Math.round(baseX + offsetX)));
  const y = Math.max(0, Math.min(mediaHeight - h, Math.round(baseY + offsetY)));
  return { x, y, width: w, height: h };
}

/**
 * Helper used both for UI previews and unit tests to simulate authentic alpha compositing.
 */
export function applyForwardWatermarkComposite(
  rgba: Uint8ClampedArray,
  mediaWidth: number,
  mediaHeight: number,
  mask: WatermarkMaskData,
  region: WatermarkRegion,
  alphaGain = 1.0,
  blendingSpace: 'srgb' | 'linear' = 'srgb'
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgba);
  const srgbToLinear = (c: number) => {
    const n = c / 255;
    return n <= 0.04045 ? n / 12.92 : Math.pow((n + 0.055) / 1.055, 2.4);
  };
  const linearToSrgb = (l: number) => {
    const c = Math.max(0, Math.min(1, l));
    const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    return Math.round(s * 255);
  };

  for (let my = 0; my < mask.height; my++) {
    const py = region.y + my;
    if (py < 0 || py >= mediaHeight) continue;
    for (let mx = 0; mx < mask.width; mx++) {
      const px = region.x + mx;
      if (px < 0 || px >= mediaWidth) continue;

      const mIdx = my * mask.width + mx;
      const a = clamp01(mask.alpha[mIdx] * alphaGain);
      if (a <= 0.0005) continue;

      const pIdx = (py * mediaWidth + px) * 4;
      if (blendingSpace === 'linear') {
        const lr = srgbToLinear(out[pIdx]);
        const lg = srgbToLinear(out[pIdx + 1]);
        const lb = srgbToLinear(out[pIdx + 2]);
        const lmr = srgbToLinear(mask.logoR[mIdx]);
        const lmg = srgbToLinear(mask.logoG[mIdx]);
        const lmb = srgbToLinear(mask.logoB[mIdx]);
        out[pIdx] = linearToSrgb(a * lmr + (1 - a) * lr);
        out[pIdx + 1] = linearToSrgb(a * lmg + (1 - a) * lg);
        out[pIdx + 2] = linearToSrgb(a * lmb + (1 - a) * lb);
      } else {
        out[pIdx] = Math.round(a * mask.logoR[mIdx] + (1 - a) * out[pIdx]);
        out[pIdx + 1] = Math.round(a * mask.logoG[mIdx] + (1 - a) * out[pIdx + 1]);
        out[pIdx + 2] = Math.round(a * mask.logoB[mIdx] + (1 - a) * out[pIdx + 2]);
      }
    }
  }
  return out;
}
