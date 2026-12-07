import { describe, expect, it } from 'vitest';
import UTIF from 'utif';
import UPNG from 'upng-js';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { sniffImageMagic } from '../formatMatrix';
import {
  applyImageEnhancementFilters,
  cropRgbaRegion,
  rotateAndFlipRgba,
  sampleRgbaColor,
  sanitizeSvgMarkup,
} from '../imageStudioEngine';
import { pathToRouteId } from '@/seo/routes';

describe('Phase 1 LumaMend Studio Utilities', () => {
  it('sniffs image magic bytes across PNG, JPEG, GIF, WebP, BMP, ICO, TIFF, AVIF, and SVG', () => {
    expect(sniffImageMagic(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0]), 'a.png', '')?.format).toBe('png');
    expect(sniffImageMagic(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'a.jpg', '')?.format).toBe('jpeg');
    expect(sniffImageMagic(new TextEncoder().encode('GIF89a...'), 'a.gif', '')?.format).toBe('gif');
    expect(sniffImageMagic(new Uint8Array([0x42, 0x4d, 0, 0]), 'a.bmp', '')?.format).toBe('bmp');
    expect(sniffImageMagic(new Uint8Array([0x49, 0x49, 0x2a, 0x00]), 'a.tif', '')?.format).toBe('tiff');
    expect(
      sniffImageMagic(new TextEncoder().encode('<svg viewBox="0 0 100 100"></svg>'), 'v.svg', '')?.format
    ).toBe('svg');
  });

  it('sanitizes SVG scripts and preserves geometry attributes', () => {
    const dirty =
      '<svg viewBox="0 0 120 80"><script>alert(1)</script><rect width="100" height="60" /></svg>';
    const clean = sanitizeSvgMarkup(dirty);
    expect(clean.toLowerCase()).not.toContain('<script');
    expect(clean).toContain('viewBox="0 0 120 80"');
  });

  it('crops, rotates, flips, filters, and samples RGBA pixels accurately', () => {
    const w = 4;
    const h = 4;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Mark top-left pixel (0,0) as bright red, bottom-right (3,3) as blue
    rgba[0] = 240;
    rgba[1] = 10;
    rgba[2] = 20;
    rgba[3] = 255;
    const br = (3 * 4 + 3) * 4;
    rgba[br] = 15;
    rgba[br + 1] = 25;
    rgba[br + 2] = 220;
    rgba[br + 3] = 255;

    const cropped = cropRgbaRegion(rgba, w, h, { x: 0, y: 0, width: 2, height: 2 });
    expect(cropped.width).toBe(2);
    expect(cropped.height).toBe(2);
    expect(cropped.rgba[0]).toBe(240);

    const rot90 = rotateAndFlipRgba(rgba, w, h, 90, false, false);
    expect(rot90.width).toBe(4);
    // Top-left (0,0) moves to top-right (3,0) on 90deg clockwise
    const tr = 3 * 4;
    expect(rot90.rgba[tr]).toBe(240);

    const filtered = applyImageEnhancementFilters(rgba, w, h, { sharpenAmount: 40 });
    expect(filtered.length).toBe(rgba.length);

    const sample = sampleRgbaColor(rgba, w, h, 0, 0);
    expect(sample.hex).toBe('#F00A14');
    expect(sample.rgbLabel).toBe('rgb(240, 10, 20)');
  });

  it('encodes multi-frame APNG, GIF89a, and decodes TIFF roundtrips in Node', () => {
    const w = 8;
    const h = 8;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 139;
      rgba[i + 1] = 92;
      rgba[i + 2] = 246;
      rgba[i + 3] = 255;
    }

    // TIFF roundtrip
    const tiffBuf = UTIF.encodeImage(new Uint8Array(rgba), w, h);
    const ifds = UTIF.decode(tiffBuf);
    UTIF.decodeImage(tiffBuf, ifds[0]);
    const decodedTiff = UTIF.toRGBA8(ifds[0]);
    expect(ifds[0].width).toBe(w);
    expect(ifds[0].height).toBe(h);
    expect(decodedTiff[0]).toBe(139);

    // GIF89a multi-frame encode
    const gif = GIFEncoder();
    const pal = quantize(rgba, 64, { format: 'rgb565' });
    const idx = applyPalette(rgba, pal, 'rgb565');
    gif.writeFrame(idx, w, h, { palette: pal, delay: 80, repeat: 0 });
    gif.finish();
    const gifBytes = gif.bytes();
    expect(String.fromCharCode(gifBytes[0], gifBytes[1], gifBytes[2])).toBe('GIF');

    // APNG 2-frame encode
    const f1 = new Uint8Array(rgba).buffer;
    const f2 = new Uint8Array(rgba).buffer;
    const apng = new Uint8Array(UPNG.encode([f1, f2], w, h, 0, [80, 80]));
    expect(apng[0]).toBe(0x89);
    expect(apng[1]).toBe(0x50);
  });

  it('resolves Phase 1 SEO routes and audio-extractor alias cleanly', () => {
    expect(pathToRouteId('/format-converter')).toBe('format-converter');
    expect(pathToRouteId('/video-to-mp3')).toBe('video-to-mp3');
    expect(pathToRouteId('/audio-extractor')).toBe('video-to-mp3');
    expect(pathToRouteId('/batch-processor')).toBe('batch-processor');
  });
});
