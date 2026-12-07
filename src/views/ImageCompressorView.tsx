import * as React from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  FileImage,
  Loader2,
  Minimize2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  EXPORT_QUALITY_TIERS,
  decodeAnyImageFile,
  resolveConcreteImageMime,
  type DecodedEnhancedImage,
  type EnhancedImageFormat,
  type ExportQualityTier,
} from '@/engine/imageCodec';
import {
  compressRgbaImage,
  estimateSmartCompressedSize,
  resolveCompressedTargetDimensions,
  type CompressedImageResult,
  type ImageCompressOptions,
  type ImageResizeMode,
} from '@/engine/imageCompressorEngine';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { SharedExportSettingsPanel } from '@/components/studio/SharedExportSettingsPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

interface CompressQueueItem {
  id: string;
  file: File;
  decoded: DecodedEnhancedImage;
  status: 'ready' | 'compressing' | 'done' | 'error';
  result?: CompressedImageResult;
  error?: string;
}

export function ImageCompressorView() {
  const [items, setItems] = React.useState<CompressQueueItem[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [format, setFormat] = React.useState<EnhancedImageFormat>('image/webp');
  const [mode, setMode] = React.useState<'quality' | 'target-size'>('quality');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [qualityValue, setQualityValue] = React.useState(84);
  const [targetSizeValue, setTargetSizeValue] = React.useState(350);
  const [targetSizeUnit, setTargetSizeUnit] = React.useState<'KB' | 'MB'>('KB');
  const [minAcceptableQuality, setMinAcceptableQuality] = React.useState(45);

  const [resizeMode, setResizeMode] = React.useState<ImageResizeMode>('original');
  const [maxDimensionPx, setMaxDimensionPx] = React.useState(1920);
  const [scalePercent, setScalePercent] = React.useState(75);

  const [isProcessing, setIsProcessing] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressLabel, setProgressLabel] = React.useState('');
  const [zipBusy, setZipBusy] = React.useState(false);

  const itemsRef = React.useRef<CompressQueueItem[]>([]);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  React.useEffect(() => {
    return () => {
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.decoded.originalUrl);
        if (item.result?.previewUrl) URL.revokeObjectURL(item.result.previewUrl);
      }
    };
  }, []);

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  const buildOptions = (): ImageCompressOptions => ({
    format,
    mode,
    qualityTier,
    qualityValue,
    targetSizeValue,
    targetSizeUnit,
    minAcceptableQuality,
    resizeMode,
    maxDimensionPx,
    scalePercent,
  });

  const handleFilesSelected = async (files: File[]) => {
    setErrorMsg(null);
    const added: CompressQueueItem[] = [];
    for (const file of files) {
      try {
        const decoded = await decodeAnyImageFile(file);
        added.push({
          id: `${file.name}-${file.size}-${crypto.randomUUID()}`,
          file,
          decoded,
          status: 'ready',
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed to load "${file.name}".`);
      }
    }
    if (added.length > 0) {
      setItems((prev) => [...prev, ...added]);
      if (!selectedId) setSelectedId(added[0].id);
    }
  };

  const handleTierChange = (tier: ExportQualityTier) => {
    setQualityTier(tier);
    setQualityValue(EXPORT_QUALITY_TIERS[tier].imageQuality);
    setMode('quality');
  };

  const compressOne = async (item: CompressQueueItem) => {
    setIsProcessing(true);
    setErrorMsg(null);
    setItems((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, status: 'compressing', error: undefined } : it))
    );
    try {
      const res = await compressRgbaImage(
        {
          rgba: item.decoded.rgba,
          width: item.decoded.width,
          height: item.decoded.height,
          sourceFile: item.file,
          rawMetadata: item.decoded.rawMetadata,
          hasAlpha: item.decoded.hasAlpha,
        },
        buildOptions(),
        (pct, label) => {
          setProgressPct(pct);
          setProgressLabel(label);
        }
      );
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== item.id) return it;
          if (it.result?.previewUrl) URL.revokeObjectURL(it.result.previewUrl);
          return { ...it, status: 'done', result: res };
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Compression failed.';
      setErrorMsg(msg);
      setItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it))
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const compressAll = async () => {
    setIsProcessing(true);
    setErrorMsg(null);
    const opts = buildOptions();
    for (const item of itemsRef.current) {
      setSelectedId(item.id);
      setItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, status: 'compressing', error: undefined } : it))
      );
      try {
        const res = await compressRgbaImage(
          {
            rgba: item.decoded.rgba,
            width: item.decoded.width,
            height: item.decoded.height,
            sourceFile: item.file,
            rawMetadata: item.decoded.rawMetadata,
            hasAlpha: item.decoded.hasAlpha,
          },
          opts,
          (pct, label) => {
            setProgressPct(pct);
            setProgressLabel(`${item.decoded.filename}: ${label}`);
          }
        );
        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== item.id) return it;
            if (it.result?.previewUrl) URL.revokeObjectURL(it.result.previewUrl);
            return { ...it, status: 'done', result: res };
          })
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Compression failed.';
        setItems((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it))
        );
      }
    }
    setIsProcessing(false);
  };

  const handleDownloadZip = async () => {
    const done = items.filter((i) => i.status === 'done' && i.result);
    if (done.length === 0) return;
    setZipBusy(true);
    try {
      const zip = new JSZip();
      for (const item of done) {
        if (item.result) zip.file(item.result.outputFilename, item.result.blob);
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      triggerValidatedDownload(blob, `lumamend_compressed_${Date.now()}.zip`);
    } finally {
      setZipBusy(false);
    }
  };

  const resetAll = () => {
    for (const item of items) {
      URL.revokeObjectURL(item.decoded.originalUrl);
      if (item.result?.previewUrl) URL.revokeObjectURL(item.result.previewUrl);
    }
    setItems([]);
    setSelectedId(null);
    setErrorMsg(null);
  };

  const completedCount = items.filter((i) => i.status === 'done').length;
  const resolvedDims = selectedItem
    ? resolveCompressedTargetDimensions(selectedItem.decoded.width, selectedItem.decoded.height, buildOptions())
    : null;
  const resolvedMime = selectedItem ? resolveConcreteImageMime(format, selectedItem.file) : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
              Smart Image Compressor
            </h1>
            <Badge variant="blue">WebP · AVIF (Apache-2.0) · JPEG · PNG</Badge>
          </div>
          <p className="mt-1 text-sm text-[#9999AA]">
            Adaptive perceptual image compression with measured target KB/MB loop, PSNR quality guardrail, and alpha preservation.
          </p>
        </div>

        {items.length > 0 && (
          <Button type="button" variant="outline" size="sm" onClick={resetAll} disabled={isProcessing}>
            <RotateCcw className="h-3.5 w-3.5" />
            Clear Queue
          </Button>
        )}
      </div>

      {items.length === 0 ? (
        <Dropzone
          accept="image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp,.avif"
          multiple
          title="Drop images to compress with adaptive quality control"
          subtitle="Supports PNG, JPG, JPEG, WebP, and AVIF. Preserves transparent backgrounds on PNG, WebP, and AVIF."
          formatsLabel="WEBP · AVIF · JPEG · PNG · BATCH ZIP"
          onFilesSelected={(files) => void handleFilesSelected(files)}
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,0.95fr)] min-w-0">
          <div className="space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-sm">Compression Queue ({items.length})</CardTitle>
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex min-h-[44px] sm:min-h-0 sm:h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#292938] bg-[#191924] px-3 text-xs font-medium text-[#F8F8FC] hover:border-[#8B5CF6]/50">
                      <FileImage className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      Add More
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,image/avif,.png,.jpg,.jpeg,.webp,.avif"
                        multiple
                        className="hidden"
                        onChange={(e) => {
                          const list = Array.from(e.target.files ?? []);
                          if (list.length > 0) void handleFilesSelected(list);
                          e.target.value = '';
                        }}
                      />
                    </label>
                    {items.length > 1 && (
                      <Button type="button" size="sm" onClick={() => void compressAll()} disabled={isProcessing}>
                        <Minimize2 className="h-3.5 w-3.5" />
                        Compress All ({items.length})
                      </Button>
                    )}
                    {completedCount > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => void handleDownloadZip()}
                        disabled={zipBusy}
                      >
                        <Archive className="h-3.5 w-3.5 text-[#8B5CF6]" />
                        {zipBusy ? 'Zipping...' : `Download ZIP (${completedCount})`}
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-2 max-h-52 overflow-y-auto">
                {items.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs cursor-pointer transition-colors ${
                      selectedItem?.id === item.id
                        ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/10'
                        : 'border-[#292938] bg-[#0e0e15] hover:bg-[#161622]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[#F8F8FC]">{item.decoded.filename}</p>
                      <p className="font-mono text-[11px] text-[#9999AA]">
                        {formatBytes(item.file.size)} · {item.decoded.width}×{item.decoded.height}
                        {item.decoded.hasAlpha ? ' · Transparent Alpha' : ''}
                        {item.result
                          ? ` → ${formatBytes(item.result.outputSizeBytes)} (${
                              item.result.compressionRatioPercent >= 0
                                ? `-${item.result.compressionRatioPercent}%`
                                : `+${Math.abs(item.result.compressionRatioPercent)}%`
                            })`
                          : ''}
                      </p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {item.result && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-7 px-2 text-[11px]"
                          onClick={(e) => {
                            e.stopPropagation();
                            triggerValidatedDownload(item.result!.blob, item.result!.outputFilename);
                          }}
                        >
                          <Download className="h-3 w-3" />
                        </Button>
                      )}
                      <button
                        type="button"
                        aria-label="Remove item"
                        onClick={(e) => {
                          e.stopPropagation();
                          URL.revokeObjectURL(item.decoded.originalUrl);
                          if (item.result?.previewUrl) URL.revokeObjectURL(item.result.previewUrl);
                          setItems((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 items-center justify-center rounded p-1 text-[#9999AA] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {selectedItem && (
              <BeforeAfterViewer
                beforeUrl={selectedItem.decoded.originalUrl}
                afterUrl={selectedItem.result?.previewUrl ?? null}
                width={selectedItem.result?.outputWidth ?? selectedItem.decoded.width}
                height={selectedItem.result?.outputHeight ?? selectedItem.decoded.height}
                beforeLabel={`Original (${formatBytes(selectedItem.file.size)})`}
                afterLabel={
                  selectedItem.result
                    ? `${selectedItem.result.outputFormatLabel} (${formatBytes(selectedItem.result.outputSizeBytes)} · Q${selectedItem.result.appliedQuality})`
                    : 'Compressed Preview'
                }
              />
            )}

            {selectedItem?.result?.trials && selectedItem.result.trials.length > 1 && (
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Adaptive Compression Trials</CardTitle>
                  <CardDescription>
                    Measured output size &amp; PSNR quality per iteration toward your target size.
                  </CardDescription>
                </CardHeader>
                <CardContent className="overflow-x-auto">
                  <table className="w-full text-left font-mono text-xs">
                    <thead>
                      <tr className="border-b border-[#292938] text-[#9999AA]">
                        <th className="py-1.5 pr-3">Pass</th>
                        <th className="py-1.5 pr-3">Quality</th>
                        <th className="py-1.5 pr-3">Measured Bytes</th>
                        <th className="py-1.5">PSNR (dB)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#292938]/60 text-[#F8F8FC]">
                      {selectedItem.result.trials.map((t) => (
                        <tr key={t.iteration}>
                          <td className="py-1.5 pr-3">#{t.iteration}</td>
                          <td className="py-1.5 pr-3">Q{t.quality}</td>
                          <td className="py-1.5 pr-3">{formatBytes(t.bytes)}</td>
                          <td className="py-1.5 text-emerald-300">{t.psnrDb} dB</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </CardContent>
              </Card>
            )}

            {selectedItem?.result?.warnings.map((w, i) => (
              <div
                key={i}
                className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>

          <div className="space-y-4">
            <SharedExportSettingsPanel
              mediaKind="image"
              imageFormat={format}
              onImageFormatChange={setFormat}
              resolvedImageMime={resolvedMime}
              qualityTier={qualityTier}
              onQualityTierChange={handleTierChange}
              qualityTierLockedByTargetSize={mode === 'target-size'}
              metrics={
                selectedItem && resolvedDims
                  ? {
                      originalSizeBytes: selectedItem.file.size,
                      estimatedOutputSizeLabel: estimateSmartCompressedSize(
                        selectedItem.decoded,
                        buildOptions()
                      ),
                      actualOutputSizeBytes: selectedItem.result?.outputSizeBytes,
                      originalDimensions: `${selectedItem.decoded.width}×${selectedItem.decoded.height}`,
                      outputDimensions: `${resolvedDims.width}×${resolvedDims.height}`,
                      processingTimeMs: selectedItem.result?.processingTimeMs,
                      isLossless: selectedItem.result?.isLossless,
                    }
                  : undefined
              }
              extraControls={
                <div className="space-y-4 border-t border-[#292938] pt-3">
                  {/* Compression Mode */}
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[#9999AA]">
                      Compression Strategy
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setMode('quality')}
                        className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer ${
                          mode === 'quality'
                            ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        <span className="block font-semibold">Quality Slider</span>
                        <span className="text-[10px] opacity-80">Constant visual quality</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setMode('target-size')}
                        className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer ${
                          mode === 'target-size'
                            ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        <span className="block font-semibold">Target File Size</span>
                        <span className="text-[10px] opacity-80">Adaptive trial search</span>
                      </button>
                    </div>
                  </div>

                  {mode === 'quality' ? (
                    <div className="space-y-1.5">
                      <div className="flex justify-between text-xs">
                        <span className="text-[#9999AA]">Fine Quality Level</span>
                        <span className="font-mono text-[#F8F8FC]">
                          {resolvedMime === 'image/png' ? 'Lossless (100)' : `Q ${qualityValue}`}
                        </span>
                      </div>
                      <Slider
                        value={[qualityValue]}
                        min={15}
                        max={100}
                        step={1}
                        disabled={resolvedMime === 'image/png'}
                        onValueChange={(v) => setQualityValue(v[0] ?? 84)}
                      />
                    </div>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
                      <div className="flex items-center gap-2">
                        <label className="text-xs text-[#9999AA] shrink-0">Target Size:</label>
                        <input
                          type="number"
                          min={5}
                          max={50000}
                          value={targetSizeValue}
                          onChange={(e) => setTargetSizeValue(Math.max(5, Number(e.target.value) || 5))}
                          className="w-24 rounded-lg border border-[#292938] bg-[#12121A] px-2.5 py-1.5 font-mono text-xs text-[#F8F8FC]"
                        />
                        <div className="flex rounded-lg border border-[#292938] bg-[#12121A] p-0.5 text-xs">
                          {(['KB', 'MB'] as const).map((unit) => (
                            <button
                              key={unit}
                              type="button"
                              onClick={() => setTargetSizeUnit(unit)}
                              className={`rounded px-2 py-1 font-mono cursor-pointer ${
                                targetSizeUnit === unit ? 'bg-[#8B5CF6] text-white' : 'text-[#9999AA]'
                              }`}
                            >
                              {unit}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px]">
                          <span className="text-[#9999AA]">Minimum Acceptable Quality Floor</span>
                          <span className="font-mono text-[#F8F8FC]">Q {minAcceptableQuality}</span>
                        </div>
                        <Slider
                          value={[minAcceptableQuality]}
                          min={25}
                          max={80}
                          step={5}
                          onValueChange={(v) => setMinAcceptableQuality(v[0] ?? 45)}
                        />
                      </div>
                    </div>
                  )}

                  {/* Optional Resizing */}
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[#9999AA]">
                      Dimensions (Preserved by Default)
                    </label>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'original', label: 'Original' },
                          { id: 'max-width', label: 'Max Edge' },
                          { id: 'scale-pct', label: 'Scale %' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setResizeMode(opt.id)}
                          className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                            resizeMode === opt.id
                              ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                              : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {resizeMode === 'max-width' && (
                      <div className="flex items-center gap-2 pt-1">
                        <span className="text-xs text-[#9999AA]">Max Width/Height (px):</span>
                        <input
                          type="number"
                          min={128}
                          max={8192}
                          step={64}
                          value={maxDimensionPx}
                          onChange={(e) => setMaxDimensionPx(Math.max(128, Number(e.target.value) || 1920))}
                          className="w-24 rounded-lg border border-[#292938] bg-[#12121A] px-2.5 py-1 font-mono text-xs text-[#F8F8FC]"
                        />
                      </div>
                    )}
                    {resizeMode === 'scale-pct' && (
                      <div className="space-y-1 pt-1">
                        <div className="flex justify-between text-xs">
                          <span className="text-[#9999AA]">Scale Percentage (Aspect Locked)</span>
                          <span className="font-mono text-[#F8F8FC]">{scalePercent}%</span>
                        </div>
                        <Slider
                          value={[scalePercent]}
                          min={20}
                          max={100}
                          step={5}
                          onValueChange={(v) => setScalePercent(v[0] ?? 75)}
                        />
                      </div>
                    )}
                  </div>
                </div>
              }
            />

            {isProcessing && (
              <Card>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#F8F8FC]">{progressLabel || 'Compressing...'}</span>
                    <span className="font-mono text-[#D8C7FF]">{progressPct}%</span>
                  </div>
                  <Progress value={progressPct} />
                </CardContent>
              </Card>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            {selectedItem && (
              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  size="lg"
                  className="flex-1"
                  disabled={isProcessing}
                  onClick={() => void compressOne(selectedItem)}
                >
                  {isProcessing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Minimize2 className="h-4 w-4" />
                  )}
                  {selectedItem.result ? 'Re-compress Image' : 'Compress Image'}
                </Button>

                {selectedItem.result && (
                  <Button
                    type="button"
                    size="lg"
                    variant="secondary"
                    onClick={() =>
                      triggerValidatedDownload(
                        selectedItem.result!.blob,
                        selectedItem.result!.outputFilename
                      )
                    }
                  >
                    <Download className="h-4 w-4 text-emerald-400" />
                    Download ({formatBytes(selectedItem.result.outputSizeBytes)})
                  </Button>
                )}
              </div>
            )}

            {selectedItem?.result && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {selectedItem.result.compressionRatioPercent >= 0
                    ? `Saved ${formatBytes(selectedItem.result.savedBytes)} (${selectedItem.result.compressionRatioPercent}% smaller)`
                    : `${formatBytes(selectedItem.result.outputSizeBytes)} output`}
                  {' · '}Measured PSNR: {selectedItem.result.measuredPsnrDb} dB ·{' '}
                  {selectedItem.decoded.hasAlpha
                    ? selectedItem.result.transparencyPreserved
                      ? 'Transparent alpha preserved'
                      : 'Alpha flattened'
                    : 'Verified'}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
