import * as React from 'react';
import JSZip from 'jszip';
import {
  Archive,
  CheckCircle2,
  Download,
  Eye,
  FileImage,
  Info,
  Loader2,
  Pipette,
  RotateCcw,
  Shield,
  Trash2,
} from 'lucide-react';
import {
  decodeStudioImageFile,
  processStudioImage,
  sampleRgbaColor,
  type DecodedStudioImage,
  type ImageStudioExportFormat,
  type ProcessedStudioImageResult,
  type SampledPixelColor,
} from '@/engine/imageStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

const OUTPUT_FORMATS: Array<{
  id: ImageStudioExportFormat;
  label: string;
  alpha: boolean;
  hint: string;
}> = [
  { id: 'image/png', label: 'PNG', alpha: true, hint: 'Lossless · Alpha' },
  { id: 'image/webp', label: 'WebP', alpha: true, hint: 'Compact · Alpha' },
  { id: 'image/avif', label: 'AVIF', alpha: true, hint: 'Next-gen · Alpha' },
  { id: 'image/jpeg', label: 'JPEG', alpha: false, hint: 'Photo · No Alpha' },
  { id: 'image/gif', label: 'GIF', alpha: true, hint: '256-color · Anim' },
  { id: 'image/apng', label: 'APNG', alpha: true, hint: 'Animated PNG' },
];

export function ImageConverterView() {
  const [items, setItems] = React.useState<DecodedStudioImage[]>([]);
  const [results, setResults] = React.useState<Record<string, ProcessedStudioImageResult>>({});
  const [activeIdx, setActiveIdx] = React.useState(0);
  const [targetFormat, setTargetFormat] = React.useState<ImageStudioExportFormat>('image/webp');
  const [quality, setQuality] = React.useState(88);
  const [preserveMetadata, setPreserveMetadata] = React.useState(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [isBusy, setIsBusy] = React.useState(false);
  const [isZipping, setIsZipping] = React.useState(false);
  const [pickedColor, setPickedColor] = React.useState<SampledPixelColor | null>(null);
  const [pickerActive, setPickerActive] = React.useState(false);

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

  const handleFilesSelected = async (files: File[]) => {
    setErrorMsg(null);
    const decodedList: DecodedStudioImage[] = [];
    for (const f of files) {
      try {
        const d = await decodeStudioImageFile(f);
        decodedList.push(d);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed to decode ${f.name}`);
      }
    }
    if (decodedList.length > 0) {
      setItems((prev) => [...prev, ...decodedList]);
    }
  };

  const handleConvertAll = async () => {
    if (items.length === 0 || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    try {
      const nextMap: Record<string, ProcessedStudioImageResult> = {};
      for (let i = 0; i < items.length; i++) {
        const d = items[i];
        const key = `${d.filename}-${i}`;
        const prev = results[key];
        if (prev) URL.revokeObjectURL(prev.previewUrl);
        nextMap[key] = await processStudioImage(d, {
          targetFormat,
          quality,
          preserveMetadata,
        });
      }
      setResults(nextMap);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Image conversion failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleDownloadZip = async () => {
    const entries = Object.values(results);
    if (entries.length === 0) return;
    setIsZipping(true);
    try {
      const zip = new JSZip();
      entries.forEach((r) => zip.file(r.outputFilename, r.blob));
      const blob = await zip.generateAsync({ type: 'blob' });
      triggerValidatedDownload(blob, `lumamend_images_${entries.length}.zip`);
    } finally {
      setIsZipping(false);
    }
  };

  const activeItem = items[activeIdx];
  const activeKey = activeItem ? `${activeItem.filename}-${activeIdx}` : '';
  const activeResult = activeKey ? results[activeKey] : undefined;
  const activeFormatSpec = OUTPUT_FORMATS.find((f) => f.id === targetFormat)!;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">Image Converter</h1>
          <p className="text-sm text-[#9999AA]">
            Convert JPG, PNG, WebP, AVIF, GIF, BMP, ICO, TIFF, SVG, and browser-supported HEIC locally at native resolution.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={items.length === 0 || isBusy}
            onClick={handleConvertAll}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileImage className="h-4 w-4" />}
            Convert {items.length > 1 ? `All (${items.length})` : 'Image'}
          </Button>
          {Object.keys(results).length > 1 && (
            <Button
              type="button"
              variant="secondary"
              disabled={isZipping}
              onClick={handleDownloadZip}
              className="min-h-[44px]"
            >
              {isZipping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4 text-[#8B5CF6]" />}
              Download ZIP
            </Button>
          )}
          {items.length > 0 && !isBusy && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                for (const it of items) URL.revokeObjectURL(it.originalUrl);
                for (const r of Object.values(results)) URL.revokeObjectURL(r.previewUrl);
                setItems([]);
                setResults({});
                setActiveIdx(0);
                setPickedColor(null);
                setErrorMsg(null);
              }}
              className="min-h-[44px]"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          )}
        </div>
      </div>

      <Dropzone
        accept="image/*,.png,.jpg,.jpeg,.webp,.avif,.gif,.bmp,.ico,.tiff,.tif,.svg,.heic,.heif"
        multiple
        compact={items.length > 0}
        modeIcon="image"
        title="Drop images to inspect, pick colors, view EXIF, or convert"
        subtitle="Preserves exact dimensions and aspect ratio by default with optional privacy metadata removal."
        formatsLabel="JPG · PNG · WEBP · AVIF · GIF · BMP · TIFF · ICO · SVG · HEIC"
        error={errorMsg}
        onFilesSelected={(files) => void handleFilesSelected(files)}
      />

      {activeItem && (
        <div className="grid gap-6 lg:grid-cols-12">
          {/* Preview & Color Picker */}
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base truncate">{activeItem.filename}</CardTitle>
                    <CardDescription className="font-mono text-[11px]">
                      {activeItem.formatLabel} · {activeItem.width}×{activeItem.height} ·{' '}
                      {formatBytes(activeItem.file.size)} · {activeItem.hasAlpha ? 'Has Alpha' : 'Opaque'}
                    </CardDescription>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={pickerActive ? 'default' : 'outline'}
                    onClick={() => setPickerActive((v) => !v)}
                    className="min-h-[44px] lg:min-h-0"
                  >
                    <Pipette className="h-3.5 w-3.5" />
                    {pickerActive ? 'Click Image to Sample' : 'Color Picker'}
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="relative overflow-hidden rounded-xl border border-[#292938] bg-[#0a0a0f] flex items-center justify-center p-2">
                  <img
                    src={activeResult ? activeResult.previewUrl : activeItem.originalUrl}
                    alt={activeItem.filename}
                    onClick={(e) => {
                      if (!pickerActive) return;
                      const rect = e.currentTarget.getBoundingClientRect();
                      const nx = ((e.clientX - rect.left) / rect.width) * activeItem.width;
                      const ny = ((e.clientY - rect.top) / rect.height) * activeItem.height;
                      setPickedColor(
                        sampleRgbaColor(activeItem.rgba, activeItem.width, activeItem.height, nx, ny)
                      );
                    }}
                    className={`max-h-[420px] w-auto object-contain ${pickerActive ? 'cursor-crosshair' : ''}`}
                  />
                </div>

                {pickedColor && (
                  <div className="flex flex-wrap items-center gap-3 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 text-xs">
                    <span
                      className="h-7 w-7 rounded-lg border border-white/20 shrink-0"
                      style={{ backgroundColor: pickedColor.hex.slice(0, 7) }}
                    />
                    <span className="font-mono text-[#F8F8FC]">{pickedColor.hex}</span>
                    <span className="font-mono text-[#9999AA]">{pickedColor.rgbLabel}</span>
                    <span className="font-mono text-[#9999AA]">{pickedColor.hslLabel}</span>
                    <span className="font-mono text-[10px] text-[#9999AA]">
                      ({pickedColor.x}, {pickedColor.y})
                    </span>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Batch Queue Strip */}
            {items.length > 0 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Loaded Images ({items.length})</CardTitle>
                </CardHeader>
                <CardContent className="space-y-2">
                  {items.map((it, idx) => {
                    const key = `${it.filename}-${idx}`;
                    const res = results[key];
                    return (
                      <div
                        key={key}
                        onClick={() => setActiveIdx(idx)}
                        className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs cursor-pointer ${
                          idx === activeIdx
                            ? 'border-[#8B5CF6] bg-[#8B5CF6]/10'
                            : 'border-[#292938] bg-[#0e0e15]'
                        }`}
                      >
                        <div className="min-w-0">
                          <p className="font-medium text-[#F8F8FC] truncate">{it.filename}</p>
                          <p className="font-mono text-[11px] text-[#9999AA]">
                            {it.width}×{it.height} · {formatBytes(it.file.size)}
                            {res ? ` → ${res.outputFormatLabel} (${formatBytes(res.outputSizeBytes)})` : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {res && (
                            <Button
                              type="button"
                              size="sm"
                              variant="secondary"
                              onClick={(e) => {
                                e.stopPropagation();
                                triggerValidatedDownload(res.blob, res.outputFilename);
                              }}
                            >
                              <Download className="h-3.5 w-3.5 text-emerald-400" />
                              Save
                            </Button>
                          )}
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            onClick={(e) => {
                              e.stopPropagation();
                              URL.revokeObjectURL(it.originalUrl);
                              setItems((prev) => prev.filter((_, i) => i !== idx));
                              setActiveIdx(0);
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-[#9999AA]" />
                          </Button>
                        </div>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            )}
          </div>

          {/* Right Controls + EXIF */}
          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex items-center justify-between gap-2">
                  <CardTitle className="text-base">Target Format &amp; Privacy</CardTitle>
                  {activeFormatSpec.alpha ? (
                    <Badge variant="success">Alpha Supported</Badge>
                  ) : (
                    <Badge variant="warning">Flattens Alpha</Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {OUTPUT_FORMATS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setTargetFormat(opt.id)}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-left transition-colors cursor-pointer ${
                        targetFormat === opt.id
                          ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC]'
                      }`}
                    >
                      <span className="block text-xs font-semibold">{opt.label}</span>
                      <span className="block text-[10px] opacity-80">{opt.hint}</span>
                    </button>
                  ))}
                </div>

                {targetFormat !== 'image/png' && targetFormat !== 'image/apng' && (
                  <div className="space-y-2">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#9999AA]">Quality</span>
                      <span className="font-mono text-[#F8F8FC]">{quality}%</span>
                    </div>
                    <Slider
                      value={[quality]}
                      min={15}
                      max={100}
                      step={1}
                      onValueChange={([v]) => setQuality(v)}
                    />
                  </div>
                )}

                <label className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 text-xs text-[#F8F8FC] cursor-pointer">
                  <span className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5 text-[#8B5CF6]" />
                    {preserveMetadata ? 'Preserve Safe PNG Color Metadata' : 'Strip Metadata (Privacy Clean)'}
                  </span>
                  <input
                    type="checkbox"
                    checked={!preserveMetadata}
                    onChange={(e) => setPreserveMetadata(!e.target.checked)}
                    className="h-4 w-4 accent-[#8B5CF6]"
                  />
                </label>

                {!activeFormatSpec.alpha && activeItem.hasAlpha && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>
                      This image contains alpha transparency, which JPEG does not support. Choose PNG, WebP, or AVIF to keep transparency.
                    </span>
                  </div>
                )}

                {activeResult && (
                  <div className="space-y-2 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs">
                    <div className="flex items-center justify-between font-medium text-emerald-300">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Validated {activeResult.outputFormatLabel}
                      </span>
                      <span className="font-mono">
                        {formatBytes(activeResult.originalSizeBytes)} → {formatBytes(activeResult.outputSizeBytes)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      className="min-h-[44px] w-full"
                      onClick={() => triggerValidatedDownload(activeResult.blob, activeResult.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download {activeResult.outputFilename}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* EXIF Metadata Viewer */}
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Eye className="h-4 w-4 text-[#6D7CFF]" />
                  EXIF &amp; Image Metadata
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2 text-xs">
                {activeItem.exifFields.length === 0 ? (
                  <p className="text-[#9999AA]">
                    No EXIF camera or GPS headers present in this image ({activeItem.rawColorMetadata.report.iccProfilePresent ? 'ICC profile embedded' : 'standard sRGB'}).
                  </p>
                ) : (
                  <div className="grid grid-cols-1 gap-1.5 max-h-60 overflow-y-auto">
                    {activeItem.exifFields.map((f) => (
                      <div
                        key={f.key}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#292938] bg-[#0e0e15] px-2.5 py-1.5"
                      >
                        <span className="text-[#9999AA]">{f.label}</span>
                        <span className="font-mono text-[#F8F8FC] truncate">{f.value}</span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
