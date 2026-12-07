import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import { decodeStudioImageFile } from './imageStudioEngine';
import { encodeEnhancedImage } from './imageCodec';

export type PdfPageSizePreset = 'auto' | 'a4' | 'letter';
export type PdfOrientationPreset = 'auto' | 'portrait' | 'landscape';

export interface ImagesToPdfOptions {
  pageSize: PdfPageSizePreset;
  orientation: PdfOrientationPreset;
  marginPt: number;
}

export interface ImagesToPdfResult {
  blob: Blob;
  filename: string;
  pageCount: number;
  processingTimeMs: number;
}

export interface PdfInspectionResult {
  filename: string;
  fileSizeBytes: number;
  pageCount: number;
}

export interface RenderedPdfPage {
  pageNumber: number;
  width: number;
  height: number;
  blob: Blob;
  url: string;
  filename: string;
}

export async function convertImagesToPdf(
  files: File[],
  options: ImagesToPdfOptions,
  onProgress?: (pct: number, label: string) => void
): Promise<ImagesToPdfResult> {
  if (files.length === 0) throw new Error('Select at least 1 image to build a PDF.');
  const startedAt = performance.now();
  const doc = await PDFDocument.create();

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    onProgress?.(Math.round((i / files.length) * 90), `Embedding image ${i + 1}/${files.length}: ${file.name}`);
    const dec = await decodeStudioImageFile(file);
    try {
      const targetMime = dec.hasAlpha || dec.detectedFormat === 'png' ? 'image/png' : 'image/jpeg';
      const enc = await encodeEnhancedImage({
        rgba: dec.rgba,
        width: dec.width,
        height: dec.height,
        format: targetMime,
        quality100: 92,
        preferLossless: targetMime === 'image/png',
      });
      const bytes = new Uint8Array(await enc.blob.arrayBuffer());
      const embedded =
        targetMime === 'image/png' ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);

      const imgW = dec.width;
      const imgH = dec.height;
      const margin = Math.max(0, options.marginPt);

      let pageW = imgW + margin * 2;
      let pageH = imgH + margin * 2;
      if (options.pageSize === 'a4') {
        pageW = 595.28;
        pageH = 841.89;
      } else if (options.pageSize === 'letter') {
        pageW = 612;
        pageH = 792;
      }

      const wantLandscape =
        options.orientation === 'landscape' ||
        (options.orientation === 'auto' && imgW > imgH && options.pageSize !== 'auto');
      if (wantLandscape && pageH > pageW) {
        [pageW, pageH] = [pageH, pageW];
      } else if (options.orientation === 'portrait' && pageW > pageH) {
        [pageW, pageH] = [pageH, pageW];
      }

      const page = doc.addPage([pageW, pageH]);
      const availW = Math.max(10, pageW - margin * 2);
      const availH = Math.max(10, pageH - margin * 2);
      const scale = Math.min(availW / imgW, availH / imgH);
      const drawW = imgW * scale;
      const drawH = imgH * scale;
      const x = (pageW - drawW) / 2;
      const y = (pageH - drawH) / 2;
      page.drawImage(embedded, { x, y, width: drawW, height: drawH });
    } finally {
      URL.revokeObjectURL(dec.originalUrl);
    }
  }

  onProgress?.(95, 'Serializing PDF bytes...');
  const pdfBytes = await doc.save();
  const copy = new Uint8Array(pdfBytes.byteLength);
  copy.set(pdfBytes);
  const blob = new Blob([copy], { type: 'application/pdf' });
  const baseName = files.length === 1 ? files[0].name.replace(/\.[^.]+$/, '') : `lumamend_${files.length}_pages`;
  onProgress?.(100, `PDF Ready (${files.length} pages)`);
  return {
    blob,
    filename: `${baseName}.pdf`,
    pageCount: files.length,
    processingTimeMs: Math.round(performance.now() - startedAt),
  };
}

let pdfWorkerConfigured = false;
async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist');
  if (!pdfWorkerConfigured) {
    const workerUrlMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrlMod.default;
    pdfWorkerConfigured = true;
  }
  return pdfjs;
}

export async function inspectPdfDocument(file: File): Promise<PdfInspectionResult> {
  const pdfjs = await loadPdfJs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  try {
    return {
      filename: file.name,
      fileSizeBytes: file.size,
      pageCount: pdf.numPages,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export async function renderPdfPagesToImages(
  file: File,
  options: {
    scale: 1 | 1.5 | 2;
    format: 'image/png' | 'image/jpeg' | 'image/webp';
    startPage: number;
    endPage: number;
  },
  onProgress?: (pct: number, label: string) => void
): Promise<{ pages: RenderedPdfPage[]; zipBlob: Blob; zipFilename: string }> {
  const pdfjs = await loadPdfJs();
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjs.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  const total = pdf.numPages;
  const pStart = Math.max(1, Math.min(total, options.startPage));
  const pEnd = Math.max(pStart, Math.min(total, options.endPage));
  const ext =
    options.format === 'image/jpeg' ? 'jpg' : options.format === 'image/webp' ? 'webp' : 'png';
  const base = file.name.replace(/\.[^.]+$/, '');
  const zip = new JSZip();
  const pages: RenderedPdfPage[] = [];

  try {
    const count = pEnd - pStart + 1;
    for (let p = pStart; p <= pEnd; p++) {
      onProgress?.(Math.round(((p - pStart) / count) * 90), `Rendering PDF page ${p}/${pEnd}...`);
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale: options.scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(viewport.width));
      canvas.height = Math.max(1, Math.round(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D Canvas context unavailable for PDF rendering.');

      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;

      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(
          (b) => (b && b.size > 0 ? resolve(b) : reject(new Error('PDF page image encoding failed.'))),
          options.format,
          0.92
        )
      );
      const filename = `${base}_page_${String(p).padStart(3, '0')}.${ext}`;
      zip.file(filename, blob);
      pages.push({
        pageNumber: p,
        width: canvas.width,
        height: canvas.height,
        blob,
        url: URL.createObjectURL(blob),
        filename,
      });
    }

    onProgress?.(95, 'Packaging pages ZIP...');
    const zipBlob = await zip.generateAsync({ type: 'blob' });
    onProgress?.(100, `Rendered ${pages.length} pages`);
    return { pages, zipBlob, zipFilename: `${base}_pages_${pages.length}.zip` };
  } finally {
    await loadingTask.destroy();
  }
}
