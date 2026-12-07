import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { ROUTE_LIST } from '@/seo/routes';

const REQUIRED_SEO_PATHS = [
  '/image-converter',
  '/image-compressor',
  '/image-upscaler',
  '/background-remover',
  '/image-resizer',
  '/video-converter',
  '/video-compressor',
  '/video-upscaler',
  '/video-to-gif',
  '/video-to-mp3',
  '/audio-converter',
  '/audio-compressor',
  '/format-converter',
  '/batch-processor',
  '/ai-image-enhancer',
];

describe('Phase 5 SEO Routes & Netlify Deployment Assets', () => {
  it('contains all 15 descriptive SEO landing routes with unique titles and descriptions', () => {
    const paths = new Set(ROUTE_LIST.map((r) => r.path));
    const titles = new Set(ROUTE_LIST.map((r) => r.title));
    const descriptions = new Set(ROUTE_LIST.map((r) => r.description));

    for (const p of REQUIRED_SEO_PATHS) {
      expect(paths.has(p)).toBe(true);
    }
    expect(titles.size).toBe(ROUTE_LIST.length);
    expect(descriptions.size).toBe(ROUTE_LIST.length);
  });

  it('includes valid netlify.toml, .netlifyignore, and THIRD-PARTY-LICENSES.md at repo root', () => {
    const root = path.resolve(import.meta.dirname, '../../..');
    const netlifyToml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
    expect(netlifyToml).toContain('command = "npm run build"');
    expect(netlifyToml).toContain('publish = "dist"');
    expect(netlifyToml).toContain('to = "/index.html"');
    expect(netlifyToml).toContain('status = 200');

    const ignore = fs.readFileSync(path.join(root, '.netlifyignore'), 'utf8');
    expect(ignore).toContain('test-assets/');

    const licenses = fs.readFileSync(path.join(root, 'THIRD_PARTY_LICENSES.md'), 'utf8');
    expect(licenses).toContain('pdf-lib');
    expect(licenses).toContain('@huggingface/transformers');
    expect(licenses).toContain('Mediabunny');
  });
});
