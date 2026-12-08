import { describe, expect, it } from 'vitest';
import {
  WATERMARK_PROFILES,
  WATERMARK_REGISTRY,
  WATERMARK_REGISTRY_LIST,
  applyForwardWatermarkComposite,
  computeCornerRegion,
  computeGeminiSparkleSpec,
} from '../profiles';
import { detectGeminiSparkle, buildWatermarkMaskLayers } from '../maskDetector';
import { detectWatermark, reconstructFullImage } from '../reverseAlpha';
import { reconstructHybridImage } from '../hybridPipeline';
import { detectC2paContentCredentials } from '../pngMetadata';
import { ROUTE_LIST, pathToRouteId } from '@/seo/routes';
import type { WatermarkCalibration } from '../types';

function makeBeigeStoneTexture(width: number, height: number, seed = 42): Uint8ClampedArray {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const hash = ((Math.imul(x ^ seed, 73856093) ^ Math.imul(y + seed, 19349663)) >>> 0) % 256;
      const grain = (hash / 255 - 0.5) * 14;
      const vein = Math.sin(x * 0.045 + Math.cos(y * 0.03) * 1.6) * 10;
      const r = Math.max(20, Math.min(235, Math.round(188 + vein + grain)));
      const g = Math.max(20, Math.min(235, Math.round(176 + vein * 0.9 + grain * 0.9)));
      const b = Math.max(20, Math.min(235, Math.round(154 + vein * 0.75 + grain * 0.85)));
      rgba[idx] = r;
      rgba[idx + 1] = g;
      rgba[idx + 2] = b;
      rgba[idx + 3] = 255;
    }
  }
  return rgba;
}

describe('Gemini visible sparkle detector, reconstruction & V3 safety rails', () => {
  it('registers Gemini Sparkle and Flow profiles in WATERMARK_REGISTRY', () => {
    expect(WATERMARK_REGISTRY['gemini-sparkle']).toBeDefined();
    expect(WATERMARK_REGISTRY['gemini-video-sparkle']).toBeDefined();
    expect(WATERMARK_REGISTRY['flow-omni-sparkle-48']).toBeDefined();
    expect(WATERMARK_REGISTRY_LIST.length).toBeGreaterThanOrEqual(7);
    expect(WATERMARK_REGISTRY['gemini-sparkle'].confidenceThreshold).toBeGreaterThanOrEqual(0.5);
  });

  it('exposes dedicated SEO routes for /gemini-watermark-cleanup and /google-flow-cleanup', () => {
    expect(pathToRouteId('/gemini-watermark-cleanup')).toBe('gemini-watermark-cleanup');
    expect(pathToRouteId('/google-flow-cleanup')).toBe('google-flow-cleanup');
    expect(pathToRouteId('/audio-extractor')).toBe('video-to-mp3');
    expect(pathToRouteId('/image-to-pdf')).toBe('pdf-tools');
    expect(pathToRouteId('/pdf-to-images')).toBe('pdf-tools');
    expect(pathToRouteId('/extract-frames')).toBe('video-cutter');

    const paths = new Set(ROUTE_LIST.map((r) => r.path));
    expect(paths.has('/gemini-watermark-cleanup')).toBe(true);
    expect(paths.has('/google-flow-cleanup')).toBe(true);
  });

  it.each([
    { label: 'Portrait 1536x2048', width: 1536, height: 2048 },
    { label: 'Landscape 1920x1080', width: 1920, height: 1080 },
    { label: 'Square 1024x1024', width: 1024, height: 1024 },
    { label: 'Crop 256x256', width: 256, height: 256 },
  ])('detects and cleans synthetic Gemini sparkle on beige stone ($label)', ({ width, height }) => {
    const clean = makeBeigeStoneTexture(width, height, width + 11);
    const profile = WATERMARK_PROFILES['gemini-sparkle'];
    const spec = computeGeminiSparkleSpec(width, height);
    const mask = profile.buildMask(spec.size, spec.size);
    const region = computeCornerRegion(width, height, profile, 'bottom-right', 1.0);

    const marked = applyForwardWatermarkComposite(clean, width, height, mask, region, 1.0, 'srgb');

    const directDet = detectGeminiSparkle(marked, width, height);
    expect(directDet).not.toBeNull();
    expect(directDet!.selectedVariant).toBe('gemini-sparkle');
    expect(directDet!.confidence).toBeGreaterThanOrEqual(0.56);

    const det = detectWatermark(marked, width, height, 'gemini-sparkle');
    expect(det.status).toBe('detected-validated');
    expect(det.selectedVariant).toBe('gemini-sparkle');
    expect(Math.abs(det.region.x - region.x)).toBeLessThanOrEqual(8);
    expect(Math.abs(det.region.y - region.y)).toBeLessThanOrEqual(8);

    const calibration: WatermarkCalibration = {
      variantId: 'gemini-sparkle',
      anchor: det.candidates[0]?.corner ?? 'bottom-right',
      offsetX: 0,
      offsetY: 0,
      scale: det.scale,
      alphaGain: det.recommendedAlphaGain,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0,
      blendingSpace: 'srgb',
      reconstructionQuality: 'high',
      edgeRemoval: 75,
      textureMatching: 80,
      maskExpansion: 2,
      backgroundType: 'sand',
    };

    const mathRec = reconstructFullImage(marked, width, height, calibration, det);
    expect(mathRec.metrics.validatedRecovery).toBe(true);
    expect(mathRec.metrics.outsidePreservationRate).toBe(100);
    expect(mathRec.metrics.residualReductionPercent).toBeGreaterThan(75);

    const layers = buildWatermarkMaskLayers(marked, width, height, calibration, det);
    expect(layers.mainMask.some((v) => v > 0)).toBe(true);
    expect(layers.aaEdgeMask.some((v) => v > 0)).toBe(true);

    // Measure reconstruction RMSE inside watermarked pixels vs original clean texture
    let sumSqMarked = 0;
    let sumSqCleaned = 0;
    let activeCount = 0;
    for (let my = 0; my < region.height; my++) {
      for (let mx = 0; mx < region.width; mx++) {
        if (mask.alpha[my * spec.size + mx] < 0.08) continue;
        const pIdx = ((region.y + my) * width + (region.x + mx)) * 4;
        for (let c = 0; c < 3; c++) {
          const dBefore = marked[pIdx + c] - clean[pIdx + c];
          const dAfter = mathRec.outputRgba[pIdx + c] - clean[pIdx + c];
          sumSqMarked += dBefore * dBefore;
          sumSqCleaned += dAfter * dAfter;
        }
        activeCount += 3;
      }
    }
    const rmseBefore = Math.sqrt(sumSqMarked / Math.max(1, activeCount));
    const rmseAfter = Math.sqrt(sumSqCleaned / Math.max(1, activeCount));
    expect(rmseAfter).toBeLessThan(rmseBefore * 0.4);
  });

  it('supports hybrid texture recovery on lossy quantized Gemini sparkle without solid fill', async () => {
    const width = 1024;
    const height = 1024;
    const clean = makeBeigeStoneTexture(width, height, 77);
    const profile = WATERMARK_PROFILES['gemini-sparkle'];
    const spec = computeGeminiSparkleSpec(width, height);
    const mask = profile.buildMask(spec.size, spec.size);
    const region = computeCornerRegion(width, height, profile, 'bottom-right', 1.0);
    const marked = applyForwardWatermarkComposite(clean, width, height, mask, region, 1.0, 'srgb');

    // Simulate mild 4:2:0 / compression noise perturbation
    const noisy = new Uint8ClampedArray(marked);
    for (let i = 0; i < noisy.length; i += 4) {
      const jitter = ((i * 7) % 5) - 2;
      noisy[i] = Math.max(0, Math.min(255, noisy[i] + jitter));
      noisy[i + 1] = Math.max(0, Math.min(255, noisy[i + 1] - jitter));
      noisy[i + 2] = Math.max(0, Math.min(255, noisy[i + 2] + jitter));
    }

    const det = detectWatermark(noisy, width, height, 'gemini-sparkle');
    expect(det.status).toBe('detected-validated');

    const calibration: WatermarkCalibration = {
      variantId: 'gemini-sparkle',
      anchor: det.candidates[0]?.corner ?? 'bottom-right',
      offsetX: 0,
      offsetY: 0,
      scale: det.scale,
      alphaGain: det.recommendedAlphaGain,
      maxAlphaClamp: 0.95,
      edgeDeringing: 0.1,
      blendingSpace: 'srgb',
      reconstructionQuality: 'standard',
      edgeRemoval: 75,
      textureMatching: 80,
      maskExpansion: 2,
      backgroundType: 'sand',
    };

    const hybrid = await reconstructHybridImage(noisy, width, height, calibration, det);
    expect(hybrid.metrics.outsidePreservationRate).toBe(100);
    expect(hybrid.metrics.residualReductionPercent).toBeGreaterThan(60);
  });

  it('rejects clean unwatermarked stone textures so safety gate pauses auto-erasure', () => {
    const width = 1024;
    const height = 1024;
    const clean = makeBeigeStoneTexture(width, height, 99);
    const detGemini = detectWatermark(clean, width, height, 'gemini-sparkle');
    const detAuto = detectWatermark(clean, width, height, 'auto');

    expect(detGemini.status).not.toBe('detected-validated');
    expect(detAuto.status).not.toBe('detected-validated');
  });

  it('detects C2PA Content Credentials non-destructively without stripping', () => {
    const emptyBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]);
    expect(detectC2paContentCredentials(emptyBytes).present).toBe(false);

    const enc = new TextEncoder().encode('...jumb....c2pa....urn:c2pa:manifest-store...');
    const hit = detectC2paContentCredentials(enc);
    expect(hit.present).toBe(true);
    expect(hit.note).toContain('C2PA');
  });
});
