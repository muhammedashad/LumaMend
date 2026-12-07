import { describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import { pathToRouteId } from '@/seo/routes';

describe('Phase 4 Audio & PDF Tools', () => {
  it('generates a valid PDF header cleanly via pdf-lib in Node', async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    page.drawText('LumaMend Studio Phase 4 PDF');
    const bytes = await doc.save();
    const head = new TextDecoder('ascii').decode(bytes.subarray(0, 5));
    expect(head).toBe('%PDF-');
    expect(bytes.byteLength).toBeGreaterThan(200);
  });

  it('resolves Phase 4 audio and PDF SEO routes cleanly', () => {
    expect(pathToRouteId('/audio-converter')).toBe('audio-converter');
    expect(pathToRouteId('/audio-compressor')).toBe('audio-compressor');
    expect(pathToRouteId('/speech-to-text')).toBe('speech-to-text');
    expect(pathToRouteId('/pdf-tools')).toBe('pdf-tools');
    expect(pathToRouteId('/image-to-pdf')).toBe('pdf-tools');
    expect(pathToRouteId('/pdf-to-images')).toBe('pdf-tools');
  });
});
