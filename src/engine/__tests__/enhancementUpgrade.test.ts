import { describe, expect, it } from 'vitest';
import {
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
} from '../capabilities';
import { parseEncodedImageDimensions } from '../exportValidation';
import {
  compositeRgbaOnMatte,
  hasAlphaTransparency,
  lanczosResampleRgba,
} from '../imageCodec';
import { resolveCompressedTargetDimensions } from '../imageCompressorEngine';
import { THIRD_PARTY_LICENSES } from '../modelLicenses';
import {
  PERFORMANCE_MODE_CONFIGS,
  applyPreFilterRgbLut,
  computeRegionSad,
  computeTileGrid,
  upscaleCatmullCasRgba,
} from '../neuralTiledUpscaler';
import {
  TemporalConsistencyStabilizer,
  resolveAspectPreservedVideoSize,
} from '../videoEnhancementShared';

function makeMockHardware(overrides: Partial<HardwareCapabilityProfile> = {}): HardwareCapabilityProfile {
  return {
    hasWebGPU: true,
    webGpuMaxTextureDimension2D: 8192,
    webGpuMaxBufferSizeBytes: 1024 * 1024 * 1024,
    hasWebAssembly: true,
    hasWebWorkers: true,
    hasOffscreenCanvas: true,
    hasWebCodecs: true,
    hardwareConcurrency: 12,
    deviceMemoryGb: 16,
    isLowMemoryDevice: false,
    maxSafeImagePixels: 100_000_000,
    maxSafeVideoOutputPixels: 3840 * 2160,
    videoCodecs: {
      h264: { id: 'h264', mediabunnyCodec: 'avc', label: 'H.264', container: 'mp4', supported: true, supportsQuantizer: false, note: '' },
      h265: { id: 'h265', mediabunnyCodec: 'hevc', label: 'H.265', container: 'mp4', supported: true, supportsQuantizer: false, note: '' },
      av1: { id: 'av1', mediabunnyCodec: 'av1', label: 'AV1', container: 'mp4', supported: true, supportsQuantizer: true, note: '' },
      vp9: { id: 'vp9', mediabunnyCodec: 'vp9', label: 'VP9', container: 'webm', supported: true, supportsQuantizer: true, note: '' },
    },
    imageFormatsSupported: { png: true, webp: true, jpeg: true, avif: true },
    ...overrides,
  };
}

describe('AI Upscaling & Smart Compression Core Engine', () => {
  it('enforces hardware/memory guardrails and safe upscale recommendations', () => {
    const desktopHw = makeMockHardware();
    const lowMemHw = makeMockHardware({
      hasWebGPU: false,
      deviceMemoryGb: 4,
      isLowMemoryDevice: true,
      maxSafeImagePixels: 48_000_000,
      maxSafeVideoOutputPixels: 1920 * 1080,
    });

    // 4K image at 4x = 15360x8640 (132 MP) -> blocked safely with 2x recommendation
    const img4k4x = evaluateUpscaleFeasibility('image', 3840, 2160, 4, desktopHw);
    expect(img4k4x.allowed).toBe(false);
    expect(img4k4x.recommendedScale).toBe(2);

    // 1080p image at 4x = 7680x4320 (33 MP) -> allowed on desktop
    const img1080p4x = evaluateUpscaleFeasibility('image', 1920, 1080, 4, desktopHw);
    expect(img1080p4x.allowed).toBe(true);
    expect(img1080p4x.targetWidth).toBe(7680);
    expect(img1080p4x.targetHeight).toBe(4320);

    // 540p video at 4x (3840x2160 / 4K) -> allowed with WebGPU/16GB, blocked on low-memory CPU device
    expect(evaluateUpscaleFeasibility('video', 960, 540, 4, desktopHw).allowed).toBe(true);
    const lowVid4x = evaluateUpscaleFeasibility('video', 960, 540, 4, lowMemHw);
    expect(lowVid4x.allowed).toBe(false);
    expect(lowVid4x.recommendedScale).toBe(2);

    // 720p video 4x (5120x2880) and 1080p video 4x (7680x4320) -> blocked cleanly recommending 2x
    expect(evaluateUpscaleFeasibility('video', 1280, 720, 4, desktopHw).allowed).toBe(false);
    expect(evaluateUpscaleFeasibility('video', 1920, 1080, 4, desktopHw).allowed).toBe(false);
  });

  it('preserves exact aspect ratios across image resize & even video presets', () => {
    const compResize = resolveCompressedTargetDimensions(2400, 1600, {
      resizeMode: 'max-width',
      maxDimensionPx: 1200,
      scalePercent: 100,
    });
    expect(compResize).toEqual({ width: 1200, height: 800 });

    const landscape1080 = resolveAspectPreservedVideoSize(1280, 720, '1080p');
    expect(landscape1080).toEqual({ width: 1920, height: 1080 });

    const portrait1080 = resolveAspectPreservedVideoSize(720, 1280, '1080p');
    expect(portrait1080).toEqual({ width: 1080, height: 1920 });
  });

  it('preserves alpha transparency without fringe artifacts during Lanczos-3 resampling', () => {
    const srcW = 32;
    const srcH = 32;
    const rgba = new Uint8ClampedArray(srcW * srcH * 4);
    for (let y = 0; y < srcH; y++) {
      for (let x = 0; x < srcW; x++) {
        const p = (y * srcW + x) * 4;
        const inside = x >= 8 && x < 24 && y >= 8 && y < 24;
        rgba[p] = inside ? 220 : 0;
        rgba[p + 1] = inside ? 60 : 0;
        rgba[p + 2] = inside ? 180 : 0;
        rgba[p + 3] = inside ? 200 : 0;
      }
    }

    expect(hasAlphaTransparency(rgba)).toBe(true);
    const up = lanczosResampleRgba(rgba, srcW, srcH, 64, 64);
    expect(up.length).toBe(64 * 64 * 4);
    expect(hasAlphaTransparency(up)).toBe(true);
    // Transparent corner remains alpha === 0
    expect(up[3]).toBe(0);
    // Center opaque pixel keeps vibrant RGB and preserved alpha
    const c = (32 * 64 + 32) * 4;
    expect(up[c]).toBeGreaterThan(200);
    expect(up[c + 3]).toBeGreaterThan(185);

    const composited = compositeRgbaOnMatte(rgba, [255, 255, 255]);
    expect(composited[0]).toBe(255);
    expect(composited[3]).toBe(255);
  });

  it('stabilizes static temporal shimmer without ghosting across scene cuts', () => {
    const stab = new TemporalConsistencyStabilizer();
    const w = 32;
    const h = 32;
    const staticSrc = new Uint8ClampedArray(w * h * 4).fill(90);
    for (let i = 3; i < staticSrc.length; i += 4) staticSrc[i] = 255;

    const frame0Out = new Uint8ClampedArray(staticSrc);
    stab.processUpscaledFrame(staticSrc, w, h, frame0Out, w, h, 0.4);

    // Frame 1 adds minor neural texture flicker (+12 luminance on static region) -> damped cleanly
    const frame1Out = new Uint8ClampedArray(w * h * 4).fill(102);
    for (let i = 3; i < frame1Out.length; i += 4) frame1Out[i] = 255;
    const stabilized = stab.processUpscaledFrame(staticSrc, w, h, frame1Out, w, h, 0.4);
    expect(stabilized[0]).toBeLessThan(102);
    expect(stabilized[0]).toBeGreaterThanOrEqual(94);
    expect(stab.getAverageFlickerSuppressionPercent()).toBeGreaterThan(0);

    // Frame 2 triggers hard scene cut (intensity jumps +90) -> must NOT ghost old scene
    const newScene = new Uint8ClampedArray(w * h * 4).fill(210);
    for (let i = 3; i < newScene.length; i += 4) newScene[i] = 255;
    const cutOut = stab.processUpscaledFrame(newScene, w, h, new Uint8ClampedArray(newScene), w, h, 0.4);
    expect(stab.sceneCuts).toBe(1);
    expect(cutOut[0]).toBe(210);
  });

  it('parses ISOBMFF AVIF ispe header dimensions & verifies permissive component licenses', () => {
    // Minimal synthetic ftyp+ispe buffer representing 2400x1600 AVIF
    const buf = new Uint8Array(32);
    buf.set([0x00, 0x00, 0x00, 0x10, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66], 0);
    buf.set([0x69, 0x73, 0x70, 0x65, 0x00, 0x00, 0x00, 0x00], 12);
    const dv = new DataView(buf.buffer);
    dv.setUint32(20, 2400, false);
    dv.setUint32(24, 1600, false);

    expect(parseEncodedImageDimensions(buf, 'image/avif')).toEqual({
      width: 2400,
      height: 1600,
    });

    for (const lic of THIRD_PARTY_LICENSES) {
      expect(lic.commercialUse).toBe(true);
      expect(lic.localExecutionOnly).toBe(true);
      expect(lic.license).not.toMatch(/GPLv3-only|NC/i);
    }
  });

  it('computes 4-tile 1080p WebGPU layout, motion SAD, LUT bilateral filter & fixed-point CAS scaler', () => {
    const webGpu1080p = computeTileGrid(1920, 1080, 2, 'webgpu', false, 16);
    expect(webGpu1080p.tilesX).toBe(2);
    expect(webGpu1080p.tilesY).toBe(2);
    expect(webGpu1080p.tiles).toHaveLength(4);
    expect(webGpu1080p.maxTileW).toBe(984);

    const wasm1080p = computeTileGrid(1920, 1080, 2, 'wasm', false, 12);
    expect(wasm1080p.tiles.length).toBeGreaterThan(20);
    expect(wasm1080p.maxTileW).toBe(192);

    expect(PERFORMANCE_MODE_CONFIGS.fast.keyframeInterval).toBeGreaterThan(
      PERFORMANCE_MODE_CONFIGS.balanced.keyframeInterval
    );
    expect(PERFORMANCE_MODE_CONFIGS.quality.keyframeInterval).toBe(1);

    // Region SAD motion detection
    const a = new Uint8ClampedArray(16 * 16 * 4).fill(100);
    const b = new Uint8ClampedArray(a);
    expect(computeRegionSad(a, b, 16, 0, 0, 16, 16)).toBe(0);
    for (let i = 0; i < b.length; i += 4) {
      b[i] = 130;
      b[i + 1] = 130;
      b[i + 2] = 130;
    }
    expect(computeRegionSad(a, b, 16, 0, 0, 16, 16)).toBe(30);

    // LUT bilateral noise damping + Catmull-Rom CAS upscaler
    const rgbIn = new Uint8ClampedArray(12 * 12 * 3).fill(120);
    rgbIn[(5 * 12 + 5) * 3] = 132;
    const rgbOut = new Uint8ClampedArray(rgbIn.length);
    applyPreFilterRgbLut(rgbIn, rgbOut, 12, 12, 60, 40);
    expect(rgbOut[(5 * 12 + 5) * 3]).toBeLessThan(132);

    const up = upscaleCatmullCasRgba(a, 16, 16, 32, 32, 25);
    expect(up).toHaveLength(32 * 32 * 4);
    expect(up[0]).toBe(100);
    expect(up[3]).toBe(255);
  });
});
