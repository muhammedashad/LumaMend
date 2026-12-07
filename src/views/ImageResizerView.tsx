import * as React from 'react';
import JSZip from 'jszip';
import {
  Archive,
  Crop,
  Download,
  FlipHorizontal2,
  FlipVertical2,
  Link2,
  Link2Off,
  Loader2,
  RotateCw,
  Sliders,
} from 'lucide-react';
import {
  DEFAULT_IMAGE_ADJUSTMENTS,
  decodeStudioImageFile,
  processStudioImage,
  type DecodedStudioImage,
  type ImageAdjustments,
  type ImageCropRect,
  type ImageStudioExportFormat,
  type ProcessedStudioImageResult,
} from '@/engine/imageStudioEngine';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

type AspectPreset = 'free' | '1:1' | '4:3' | '16:9' | '9:16' | '4:5';

export function ImageResizerView() {
  const [items, setItems] = React.useState<DecodedStudioImage[]>([]);
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [results, setResults] = React.useState<Record<string, ProcessedStudioImageResult>>({});

  // Resize state
  const [targetW, setTargetW] = React.useState<number>(0);
  const [targetH, setTargetH] = React.useState<number>(0);
  const [lockAspect, setLockAspect] = React.useState(true);

  // Crop state
  const [enableCrop, setEnableCrop] = React.useState(false);
  const [aspectPreset, setAspectPreset] = React.useState<AspectPreset>('free');
  const [cropRect, setCropRect] = React.useState<ImageCropRect>({ x: 0, y: 0, width: 100, height: 100 });

  // Rotate / Flip
  const [rotateDeg, setRotateDeg] = React.useState(0);
  const [flipH, setFlipH] = React.useState(false);
  const [flipV, setFlipV] = React.useState(false);

  // Adjustments (Enhancer / Denoise / Sharpen)
  const [adjustments, setAdjustments] = React.useState<ImageAdjustments>(DEFAULT_IMAGE_ADJUSTMENTS);

  const [exportFormat, setExportFormat] = React.useState<ImageStudioExportFormat>('image/png');
  const [quality, setQuality] = React.useState(90);
  const [isProcessing, setIsProcessing] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const itemsRef = React.useRef(items);
  const resultsRef = React.useRef(results);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  React.useEffect(() => {
    resultsRef.current = results;
  }, [results]);
  React.useEffect(() => {
    return () => {
      for (const it of itemsRef.current) URL.revokeObjectURL(it.originalUrl);
      for (const r of Object.values(resultsRef.current)) URL.revokeObjectURL(r.previewUrl);
    };
  }, []);

  const active = items[activeIdx];

  const syncDimensionsForImage = (img: DecodedStudioImage) => {
    setTargetW(img.width);
    setTargetH(img.height);
    setCropRect({ x: 0, y: 0, width: img.width, height: img.height });
    setRotateDeg(0);
    setFlipH(false);
    setFlipV(false);
    setEnableCrop(false);
    setAdjustments(DEFAULT_IMAGE_ADJUSTMENTS);
  };

  const handleFilesSelected = async (files: File[]) => {
    setErrorMsg(null);
    const decoded: DecodedStudioImage[] = [];
    for (const f of files) {
      try {
        decoded.push(await decodeStudioImageFile(f));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed to load ${f.name}`);
      }
    }
    if (decoded.length > 0) {
      setItems((prev) => {
        const next = [...prev, ...decoded];
        if (prev.length === 0) syncDimensionsForImage(decoded[0]);
        return next;
      });
    }
  };

  const applyAspectCrop = (preset: AspectPreset, img: DecodedStudioImage) => {
    setAspectPreset(preset);
    if (preset === 'free') {
      setCropRect({ x: 0, y: 0, width: img.width, height: img.height });
      return;
    }
    setEnableCrop(true);
    const [rw, rh] = preset.split(':').map(Number);
    const ratio = rw / rh;
    let cw = img.width;
    let ch = Math.round(cw / ratio);
    if (ch > img.height) {
      ch = img.height;
      cw = Math.round(ch * ratio);
    }
    const cx = Math.floor((img.width - cw) / 2);
    const cy = Math.floor((img.height - ch) / 2);
    setCropRect({ x: cx, y: cy, width: cw, height: ch });
    setTargetW(cw);
    setTargetH(ch);
  };

  const handleWidthChange = (nextW: number) => {
    const cleanW = Math.max(1, Math.round(nextW || 1));
    setTargetW(cleanW);
    if (lockAspect && active) {
      const baseW = enableCrop ? cropRect.width : active.width;
      const baseH = enableCrop ? cropRect.height : active.height;
      setTargetH(Math.max(1, Math.round((cleanW / Math.max(1, baseW)) * baseH)));
    }
  };

  const handleHeightChange = (nextH: number) => {
    const cleanH = Math.max(1, Math.round(nextH || 1));
    setTargetH(cleanH);
    if (lockAspect && active) {
      const baseW = enableCrop ? cropRect.width : active.width;
      const baseH = enableCrop ? cropRect.height : active.height;
      setTargetW(Math.max(1, Math.round((cleanH / Math.max(1, baseH)) * baseW)));
    }
  };

  const handleApplyAndExport = async () => {
    if (items.length === 0 || isProcessing) return;
    setIsProcessing(true);
    setErrorMsg(null);
    try {
      const outMap: Record<string, ProcessedStudioImageResult> = {};
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const key = `${it.filename}-${i}`;
        if (results[key]) URL.revokeObjectURL(results[key].previewUrl);

        // If batching multiple images, keep target aspect ratio matching source unless first item exact size
        const sameAsActive = i === activeIdx;
        const scaleW = sameAsActive
          ? targetW
          : active
            ? Math.max(1, Math.round((targetW / active.width) * it.width))
            : it.width;
        const scaleH = sameAsActive
          ? targetH
          : lockAspect && active
            ? Math.max(1, Math.round((scaleW / Math.max(1, it.width)) * it.height))
            : it.height;

        outMap[key] = await processStudioImage(it, {
          targetFormat: exportFormat,
          quality,
          preserveMetadata: true,
          crop: sameAsActive && enableCrop ? cropRect : null,
          rotateDeg,
          flipH,
          flipV,
          targetWidth: scaleW,
          targetHeight: scaleH,
          adjustments,
          filenameSuffix: '_edited',
        });
      }
      setResults(outMap);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Image transform failed.');
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadZip = async () => {
    const entries = Object.values(results);
    if (entries.length === 0) return;
    const zip = new JSZip();
    entries.forEach((r) => zip.file(r.outputFilename, r.blob));
    const blob = await zip.generateAsync({ type: 'blob' });
    triggerValidatedDownload(blob, `lumamend_resized_${entries.length}.zip`);
  };

  const activeKey = active ? `${active.filename}-${activeIdx}` : '';
  const activeRes = activeKey ? results[activeKey] : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            Image Resizer, Cropper &amp; Enhancer
          </h1>
          <p className="text-sm text-[#9999AA]">
            Resize with premultiplied Lanczos-3, crop by aspect preset, rotate/flip, denoise, and sharpen locally.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={!active || isProcessing}
            onClick={handleApplyAndExport}
            className="min-h-[44px]"
          >
            {isProcessing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sliders className="h-4 w-4" />}
            Apply &amp; Export
          </Button>
          {Object.keys(results).length > 1 && (
            <Button type="button" variant="secondary" onClick={handleDownloadZip} className="min-h-[44px]">
              <Archive className="h-4 w-4 text-[#8B5CF6]" />
              Download ZIP
            </Button>
          )}
        </div>
      </div>

      <Dropzone
        accept="image/*,.png,.jpg,.jpeg,.webp,.avif,.bmp,.tiff,.svg"
        multiple
        compact={items.length > 0}
        modeIcon="image"
        title="Drop images to resize, crop, rotate, or enhance"
        subtitle="Non-destructive Lanczos-3 scaling and lossless 90° pixel transpose."
        formatsLabel="PNG · JPG · WEBP · AVIF · TIFF · BMP · SVG"
        error={errorMsg}
        onFilesSelected={(files) => void handleFilesSelected(files)}
      />

      {active && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            {items.length > 1 && (
              <div className="flex flex-wrap gap-1.5">
                {items.map((it, idx) => (
                  <Button
                    key={`${it.filename}-${idx}`}
                    type="button"
                    size="sm"
                    variant={idx === activeIdx ? 'default' : 'outline'}
                    onClick={() => {
                      setActiveIdx(idx);
                      syncDimensionsForImage(it);
                    }}
                  >
                    {it.filename}
                  </Button>
                ))}
              </div>
            )}
            <BeforeAfterViewer
              beforeUrl={active.originalUrl}
              afterUrl={activeRes?.previewUrl ?? null}
              width={activeRes?.outputWidth ?? active.width}
              height={activeRes?.outputHeight ?? active.height}
              beforeLabel={`Original (${active.width}×${active.height})`}
              afterLabel={
                activeRes
                  ? `Edited (${activeRes.outputWidth}×${activeRes.outputHeight} · ${formatBytes(activeRes.outputSizeBytes)})`
                  : 'Apply edits to compare'
              }
            />

            {activeRes && (
              <Card>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4 text-xs">
                  <div>
                    <p className="font-semibold text-[#F8F8FC]">{activeRes.outputFilename}</p>
                    <p className="font-mono text-[#9999AA]">
                      {activeRes.originalWidth}×{activeRes.originalHeight} → {activeRes.outputWidth}×
                      {activeRes.outputHeight} · {formatBytes(activeRes.outputSizeBytes)} ·{' '}
                      {activeRes.processingTimeMs} ms
                    </p>
                  </div>
                  <Button
                    type="button"
                    className="min-h-[44px]"
                    onClick={() => triggerValidatedDownload(activeRes.blob, activeRes.outputFilename)}
                  >
                    <Download className="h-4 w-4" />
                    Download Image
                  </Button>
                </CardContent>
              </Card>
            )}
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            {/* Dimensions & Aspect Lock */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Resize Dimensions</CardTitle>
                <CardDescription>Source: {active.width}×{active.height} px</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-end gap-2">
                  <div className="flex-1 space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Width (px)</label>
                    <input
                      type="number"
                      min={1}
                      max={16384}
                      value={targetW}
                      onChange={(e) => handleWidthChange(Number(e.target.value))}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                    />
                  </div>
                  <Button
                    type="button"
                    size="icon"
                    variant={lockAspect ? 'secondary' : 'outline'}
                    aria-label="Toggle aspect lock"
                    onClick={() => setLockAspect((v) => !v)}
                    className="min-h-[44px] min-w-[44px]"
                  >
                    {lockAspect ? <Link2 className="h-4 w-4 text-[#8B5CF6]" /> : <Link2Off className="h-4 w-4" />}
                  </Button>
                  <div className="flex-1 space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Height (px)</label>
                    <input
                      type="number"
                      min={1}
                      max={16384}
                      value={targetH}
                      onChange={(e) => handleHeightChange(Number(e.target.value))}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-4 gap-1.5">
                  {[25, 50, 75, 100].map((pct) => (
                    <Button
                      key={pct}
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        setTargetW(Math.max(1, Math.round((active.width * pct) / 100)));
                        setTargetH(Math.max(1, Math.round((active.height * pct) / 100)));
                      }}
                    >
                      {pct}%
                    </Button>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* Crop & Rotate/Flip */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <Crop className="h-4 w-4 text-[#8B5CF6]" />
                  Crop, Rotate &amp; Flip
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid grid-cols-3 gap-1.5">
                  {(['free', '1:1', '4:3', '16:9', '9:16', '4:5'] as AspectPreset[]).map((p) => (
                    <Button
                      key={p}
                      type="button"
                      size="sm"
                      variant={aspectPreset === p && enableCrop ? 'secondary' : 'outline'}
                      onClick={() => applyAspectCrop(p, active)}
                    >
                      {p === 'free' ? 'Full / Free' : p}
                    </Button>
                  ))}
                </div>

                {enableCrop && (
                  <div className="grid grid-cols-4 gap-1.5 text-xs">
                    {(['x', 'y', 'width', 'height'] as const).map((field) => (
                      <div key={field} className="space-y-1">
                        <label className="block text-[10px] uppercase text-[#9999AA]">{field}</label>
                        <input
                          type="number"
                          value={cropRect[field]}
                          onChange={(e) =>
                            setCropRect((prev) => ({
                              ...prev,
                              [field]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          className="min-h-[38px] w-full rounded-lg border border-[#292938] bg-[#0e0e15] px-2 font-mono text-xs text-[#F8F8FC]"
                        />
                      </div>
                    ))}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setRotateDeg((d) => (d + 90) % 360)}
                  >
                    <RotateCw className="h-3.5 w-3.5" />
                    Rotate {rotateDeg}°
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={flipH ? 'secondary' : 'outline'}
                    onClick={() => setFlipH((v) => !v)}
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" />
                    Flip H
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={flipV ? 'secondary' : 'outline'}
                    onClick={() => setFlipV((v) => !v)}
                  >
                    <FlipVertical2 className="h-3.5 w-3.5" />
                    Flip V
                  </Button>
                </div>
              </CardContent>
            </Card>

            {/* Quick Enhancer / Denoise / Sharpen */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Tone, Denoise &amp; Sharpen</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {(
                  [
                    ['brightness', 'Brightness', -100, 100, 1],
                    ['contrast', 'Contrast', -100, 100, 1],
                    ['saturation', 'Saturation', -100, 100, 1],
                    ['denoiseAmount', 'Edge-Preserving Denoise', 0, 100, 5],
                    ['sharpenAmount', 'Unsharp Sharpen', 0, 100, 5],
                  ] as const
                ).map(([key, label, min, max, step]) => (
                  <div key={key} className="space-y-1">
                    <div className="flex justify-between">
                      <span className="text-[#9999AA]">{label}</span>
                      <span className="font-mono text-[#F8F8FC]">{adjustments[key]}</span>
                    </div>
                    <Slider
                      value={[adjustments[key]]}
                      min={min}
                      max={max}
                      step={step}
                      onValueChange={([v]) =>
                        setAdjustments((prev) => ({ ...prev, [key]: v }))
                      }
                    />
                  </div>
                ))}

                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#292938]">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Output Format</label>
                    <select
                      value={exportFormat}
                      onChange={(e) => setExportFormat(e.target.value as ImageStudioExportFormat)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value="image/png">PNG (Lossless)</option>
                      <option value="image/webp">WebP</option>
                      <option value="image/jpeg">JPEG</option>
                      <option value="image/avif">AVIF</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Quality</label>
                    <input
                      type="number"
                      min={15}
                      max={100}
                      value={quality}
                      onChange={(e) => setQuality(Number(e.target.value) || 90)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-xs text-[#F8F8FC]"
                    />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
