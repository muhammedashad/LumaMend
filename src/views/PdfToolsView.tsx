import * as React from 'react';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FileImage,
  FileText,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  convertImagesToPdf,
  inspectPdfDocument,
  renderPdfPagesToImages,
  type ImagesToPdfResult,
  type PdfInspectionResult,
  type PdfOrientationPreset,
  type PdfPageSizePreset,
  type RenderedPdfPage,
} from '@/engine/pdfStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function PdfToolsView() {
  const [tab, setTab] = React.useState<'img-to-pdf' | 'pdf-to-img'>('img-to-pdf');

  // Image to PDF state
  const [imgFiles, setImgFiles] = React.useState<File[]>([]);
  const [pageSize, setPageSize] = React.useState<PdfPageSizePreset>('auto');
  const [orientation, setOrientation] = React.useState<PdfOrientationPreset>('auto');
  const [marginPt, setMarginPt] = React.useState(0);
  const [pdfResult, setPdfResult] = React.useState<ImagesToPdfResult | null>(null);

  // PDF to Images state
  const [pdfFile, setPdfFile] = React.useState<File | null>(null);
  const [pdfInfo, setPdfInfo] = React.useState<PdfInspectionResult | null>(null);
  const [renderScale, setRenderScale] = React.useState<1 | 1.5 | 2>(1.5);
  const [renderFmt, setRenderFmt] = React.useState<'image/png' | 'image/jpeg' | 'image/webp'>('image/png');
  const [startPage, setStartPage] = React.useState(1);
  const [endPage, setEndPage] = React.useState(1);
  const [renderedPages, setRenderedPages] = React.useState<RenderedPdfPage[]>([]);
  const [pagesZip, setPagesZip] = React.useState<{ blob: Blob; filename: string } | null>(null);

  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const pagesRef = React.useRef(renderedPages);
  React.useEffect(() => {
    pagesRef.current = renderedPages;
  }, [renderedPages]);
  React.useEffect(() => {
    return () => {
      for (const p of pagesRef.current) URL.revokeObjectURL(p.url);
    };
  }, []);

  const handleBuildPdf = async () => {
    if (imgFiles.length === 0 || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setPdfResult(null);
    try {
      const res = await convertImagesToPdf(
        imgFiles,
        { pageSize, orientation, marginPt },
        (p, l) => {
          setProgressPct(p);
          setProgressMsg(l);
        }
      );
      setPdfResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PDF generation failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleSelectPdf = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    for (const p of renderedPages) URL.revokeObjectURL(p.url);
    setRenderedPages([]);
    setPagesZip(null);
    setPdfFile(f);
    try {
      const info = await inspectPdfDocument(f);
      setPdfInfo(info);
      setStartPage(1);
      setEndPage(info.pageCount);
    } catch (err) {
      setPdfInfo(null);
      setErrorMsg(err instanceof Error ? err.message : 'Failed to parse PDF document.');
    }
  };

  const handleRenderPdfPages = async () => {
    if (!pdfFile || !pdfInfo || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    for (const p of renderedPages) URL.revokeObjectURL(p.url);
    setRenderedPages([]);
    setPagesZip(null);
    try {
      const out = await renderPdfPagesToImages(
        pdfFile,
        { scale: renderScale, format: renderFmt, startPage, endPage },
        (p, l) => {
          setProgressPct(p);
          setProgressMsg(l);
        }
      );
      setRenderedPages(out.pages);
      setPagesZip({ blob: out.zipBlob, filename: out.zipFilename });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'PDF rendering failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const moveImg = (idx: number, dir: -1 | 1) => {
    setImgFiles((prev) => {
      const next = [...prev];
      const sw = idx + dir;
      if (sw < 0 || sw >= next.length) return prev;
      [next[idx], next[sw]] = [next[sw], next[idx]];
      return next;
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            PDF &amp; Document Tools
          </h1>
          <p className="text-sm text-[#9999AA]">
            Combine images into multi-page PDFs (pdf-lib MIT) or render PDF pages to PNG/JPEG/WebP archives locally (PDF.js Apache-2.0).
          </p>
        </div>
        {(imgFiles.length > 0 || pdfFile !== null) && !isBusy && (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              for (const p of renderedPages) URL.revokeObjectURL(p.url);
              setImgFiles([]);
              setPdfResult(null);
              setPdfFile(null);
              setPdfInfo(null);
              setRenderedPages([]);
              setPagesZip(null);
              setErrorMsg(null);
            }}
            className="min-h-[44px]"
          >
            <RotateCcw className="h-4 w-4" />
            Reset
          </Button>
        )}
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="img-to-pdf">
            <FileText className="h-3.5 w-3.5 mr-1.5" />
            Image to PDF
          </TabsTrigger>
          <TabsTrigger value="pdf-to-img">
            <FileImage className="h-3.5 w-3.5 mr-1.5" />
            PDF to Images
          </TabsTrigger>
        </TabsList>

        <TabsContent value="img-to-pdf" className="pt-4 space-y-4">
          <Dropzone
            accept="image/*,.png,.jpg,.jpeg,.webp,.avif,.bmp,.tiff,.svg"
            multiple
            compact={imgFiles.length > 0}
            modeIcon="image"
            title="Drop 1 or more images to compile into a PDF document"
            subtitle="Reorder pages cleanly and choose native pixel sizing, A4, or US Letter."
            formatsLabel="PNG · JPG · WEBP · AVIF · TIFF · BMP · SVG → PDF"
            error={errorMsg}
            onFilesSelected={(files) => {
              setImgFiles((prev) => [...prev, ...files]);
              setPdfResult(null);
            }}
          />

          {imgFiles.length > 0 && (
            <div className="grid gap-6 lg:grid-cols-12">
              <div className="order-2 lg:order-1 lg:col-span-7 space-y-2.5 min-w-0">
                {imgFiles.map((f, idx) => (
                  <Card key={`${f.name}-${idx}`}>
                    <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#292938] bg-[#191924] font-mono text-[#8B5CF6]">
                          p{idx + 1}
                        </span>
                        <span className="truncate font-medium text-[#F8F8FC]">{f.name}</span>
                        <span className="font-mono text-[#9999AA]">{formatBytes(f.size)}</span>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button type="button" size="icon" variant="ghost" disabled={idx === 0} onClick={() => moveImg(idx, -1)}>
                          <ArrowUp className="h-4 w-4" />
                        </Button>
                        <Button type="button" size="icon" variant="ghost" disabled={idx === imgFiles.length - 1} onClick={() => moveImg(idx, 1)}>
                          <ArrowDown className="h-4 w-4" />
                        </Button>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          onClick={() => setImgFiles((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          <Trash2 className="h-4 w-4 text-rose-300" />
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
                {isBusy && <Progress value={progressPct} />}
              </div>

              <div className="order-1 lg:order-2 lg:col-span-5 space-y-4 min-w-0">
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">PDF Layout Options</CardTitle>
                    <CardDescription>{imgFiles.length} pages queued</CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-3 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">Page Size</label>
                        <select
                          value={pageSize}
                          onChange={(e) => setPageSize(e.target.value as PdfPageSizePreset)}
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                        >
                          <option value="auto">Auto Fit Image</option>
                          <option value="a4">A4</option>
                          <option value="letter">US Letter</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">Orientation</label>
                        <select
                          value={orientation}
                          onChange={(e) => setOrientation(e.target.value as PdfOrientationPreset)}
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                        >
                          <option value="auto">Auto</option>
                          <option value="portrait">Portrait</option>
                          <option value="landscape">Landscape</option>
                        </select>
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#9999AA]">Margin</label>
                      <select
                        value={marginPt}
                        onChange={(e) => setMarginPt(Number(e.target.value))}
                        className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                      >
                        <option value={0}>Borderless (0 pt)</option>
                        <option value={18}>Compact (18 pt)</option>
                        <option value={36}>Standard (36 pt)</option>
                      </select>
                    </div>

                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={handleBuildPdf}
                      className="min-h-[44px] w-full"
                    >
                      {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
                      Generate PDF ({imgFiles.length} pages)
                    </Button>

                    {pdfResult && (
                      <div className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3">
                        <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                          <CheckCircle2 className="h-4 w-4" />
                          {pdfResult.filename} · {formatBytes(pdfResult.blob.size)}
                        </p>
                        <Button
                          type="button"
                          className="min-h-[44px] w-full"
                          onClick={() => triggerValidatedDownload(pdfResult.blob, pdfResult.filename)}
                        >
                          <Download className="h-4 w-4" />
                          Download PDF
                        </Button>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            </div>
          )}
        </TabsContent>

        <TabsContent value="pdf-to-img" className="pt-4 space-y-4">
          <Dropzone
            accept="application/pdf,.pdf"
            multiple={false}
            compact={Boolean(pdfFile)}
            title="Drop a PDF file to render its pages into images"
            subtitle="Pages render locally onto Canvas via Mozilla PDF.js without server upload."
            formatsLabel="PDF → PNG · JPEG · WEBP"
            error={errorMsg}
            onFilesSelected={(files) => void handleSelectPdf(files)}
          />

          {pdfInfo && (
            <div className="space-y-4">
              <Card>
                <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
                  <div className="sm:col-span-2 lg:col-span-1 space-y-1">
                    <span className="block text-[11px] text-[#9999AA]">Loaded PDF</span>
                    <p className="truncate font-semibold text-[#F8F8FC]">{pdfInfo.filename}</p>
                    <p className="font-mono text-[#9999AA]">
                      {pdfInfo.pageCount} pages · {formatBytes(pdfInfo.fileSizeBytes)}
                    </p>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Render Scale / DPI</label>
                    <select
                      value={renderScale}
                      onChange={(e) => setRenderScale(Number(e.target.value) as typeof renderScale)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-[#F8F8FC]"
                    >
                      <option value={1}>1× (Standard)</option>
                      <option value={1.5}>1.5× (Crisp)</option>
                      <option value={2}>2× (High DPI)</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Output Format</label>
                    <select
                      value={renderFmt}
                      onChange={(e) => setRenderFmt(e.target.value as typeof renderFmt)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-[#F8F8FC]"
                    >
                      <option value="image/png">PNG (Lossless)</option>
                      <option value="image/webp">WebP</option>
                      <option value="image/jpeg">JPEG</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#9999AA]">From p.</label>
                      <input
                        type="number"
                        min={1}
                        max={pdfInfo.pageCount}
                        value={startPage}
                        onChange={(e) => setStartPage(Math.max(1, Number(e.target.value) || 1))}
                        className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-2 font-mono text-[#F8F8FC]"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#9999AA]">To p.</label>
                      <input
                        type="number"
                        min={startPage}
                        max={pdfInfo.pageCount}
                        value={endPage}
                        onChange={(e) =>
                          setEndPage(Math.min(pdfInfo.pageCount, Math.max(startPage, Number(e.target.value) || 1)))
                        }
                        className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-2 font-mono text-[#F8F8FC]"
                      />
                    </div>
                  </div>

                  <div className="flex flex-col justify-end gap-1.5">
                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={handleRenderPdfPages}
                      className="min-h-[44px] w-full"
                    >
                      {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileImage className="h-4 w-4" />}
                      Render Pages
                    </Button>
                  </div>
                </CardContent>
              </Card>

              {isBusy && (
                <div className="space-y-1">
                  <div className="flex justify-between font-mono text-xs text-[#9999AA]">
                    <span>{progressMsg}</span>
                    <span>{progressPct}%</span>
                  </div>
                  <Progress value={progressPct} />
                </div>
              )}

              {pagesZip && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs">
                  <span className="font-semibold text-emerald-300">
                    Rendered {renderedPages.length} pages cleanly
                  </span>
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    onClick={() => triggerValidatedDownload(pagesZip.blob, pagesZip.filename)}
                  >
                    <Archive className="h-4 w-4" />
                    Download All Pages ZIP
                  </Button>
                </div>
              )}

              {renderedPages.length > 0 && (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {renderedPages.map((pg) => (
                    <Card key={pg.pageNumber}>
                      <CardContent className="p-3 space-y-2 text-xs">
                        <img
                          src={pg.url}
                          alt={`Page ${pg.pageNumber}`}
                          className="h-52 w-full rounded-lg border border-[#292938] bg-white object-contain"
                        />
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[#9999AA]">
                            p.{pg.pageNumber} · {pg.width}×{pg.height}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => triggerValidatedDownload(pg.blob, pg.filename)}
                          >
                            <Download className="h-3.5 w-3.5" />
                            Save
                          </Button>
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
