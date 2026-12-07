import * as React from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Cpu,
  Download,
  FileImage,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  detectHardwareCapabilities,
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
} from '@/engine/capabilities';
import {
  decodeAnyImageFile,
  type DecodedEnhancedImage,
  type EnhancedImageFormat,
  type ExportQualityTier,
  resolveConcreteImageMime,
} from '@/engine/imageCodec';
import {
  estimateUpscaledOutputSize,
  upscaleDecodedImage,
  type ImageUpscaleOptions,
  type UpscaledImageResult,
} from '@/engine/imageUpscalerEngine';
import type { UpscaleWorkerProgress } from '@/workers/upscale.worker';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { Dropzone } from '@/components/studio/Dropzone';
import { SharedExportSettingsPanel } from '@/components/studio/SharedExportSettingsPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

interface UpscaleQueueItem {
  id: string;
  file: File;
  decoded: DecodedEnhancedImage;
  status: 'ready' | 'processing' | 'done' | 'error';
  result?: UpscaledImageResult;
  error?: string;
}

export function ImageUpscalerView() {
  const [items, setItems] = React.useState<UpscaleQueueItem[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [caps, setCaps] = React.useState<HardwareCapabilityProfile | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const [scaleFactor, setScaleFactor] = React.useState<1 | 2 | 4>(2);
  const [noiseReduction, setNoiseReduction] = React.useState(20);
  const [artifactReduction, setArtifactReduction] = React.useState(35);
  const [detailEnhancement, setDetailEnhancement] = React.useState(30);
  const [exportFormat, setExportFormat] = React.useState<EnhancedImageFormat>('image/png');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');

  const [isProcessing, setIsProcessing] = React.useState(false);
  const [workerProgress, setWorkerProgress] = React.useState<UpscaleWorkerProgress | null>(null);
  const [zipBusy, setZipBusy] = React.useState(false);

  const itemsRef = React.useRef<UpscaleQueueItem[]>([]);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  React.useEffect(() => {
    void detectHardwareCapabilities().then(setCaps);
    return () => {
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.decoded.originalUrl);
        if (item.result?.previewUrl) URL.revokeObjectURL(item.result.previewUrl);
      }
    };
  }, []);

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  const feasibility =
    selectedItem && caps
      ? evaluateUpscaleFeasibility(
          'image',
          selectedItem.decoded.width,
          selectedItem.decoded.height,
          scaleFactor,
          caps
        )
      : null;

  const handleFilesSelected = async (files: File[]) => {
    setErrorMsg(null);
    const added: UpscaleQueueItem[] = [];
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

  const buildOptions = (): ImageUpscaleOptions => ({
    scaleFactor,
    noiseReduction,
    artifactReduction,
    detailEnhancement,
    exportFormat,
    qualityTier,
    preserveAspectRatio: true,
  });

  const processSingle = async (item: UpscaleQueueItem) => {
    setIsProcessing(true);
    setErrorMsg(null);
    setItems((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, status: 'processing', error: undefined } : it))
    );
    try {
      const res = await upscaleDecodedImage(
        item.decoded,
        buildOptions(),
        caps ?? undefined,
        (prog) => setWorkerProgress(prog)
      );
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== item.id) return it;
          if (it.result?.previewUrl) URL.revokeObjectURL(it.result.previewUrl);
          return { ...it, status: 'done', result: res };
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI image upscaling failed.';
      setErrorMsg(msg);
      setItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it))
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const processAll = async () => {
    setIsProcessing(true);
    setErrorMsg(null);
    const opts = buildOptions();
    for (const item of itemsRef.current) {
      setSelectedId(item.id);
      setItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, status: 'processing', error: undefined } : it))
      );
      try {
        const res = await upscaleDecodedImage(item.decoded, opts, caps ?? undefined, (prog) =>
          setWorkerProgress(prog)
        );
        setItems((prev) =>
          prev.map((it) => {
            if (it.id !== item.id) return it;
            if (it.result?.previewUrl) URL.revokeObjectURL(it.result.previewUrl);
            return { ...it, status: 'done', result: res };
          })
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Upscale error';
        setItems((prev) =>
          prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it))
        );
      }
    }
    setIsProcessing(false);
  };

  const handleDownloadZip = async () => {
    const completed = items.filter((i) => i.status === 'done' && i.result);
    if (completed.length === 0) return;
    setZipBusy(true);
    try {
      const zip = new JSZip();
      for (const item of completed) {
        if (item.result) zip.file(item.result.outputFilename, item.result.blob);
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerValidatedDownload(zipBlob, `lumamend_upscaled_${Date.now()}.zip`);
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
    setWorkerProgress(null);
  };

  const completedCount = items.filter((i) => i.status === 'done').length;
  const resolvedMime = selectedItem
    ? resolveConcreteImageMime(exportFormat, selectedItem.file)
    : undefined;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
              AI Image Upscaler
            </h1>
            <Badge variant="default">
              <Sparkles className="h-3 w-3" />
              SPAN 2× (Apache-2.0) · Real-ESRGAN 4× (BSD-3-Clause)
            </Badge>
          </div>
          <p className="mt-1 text-sm text-[#9999AA]">
            Tiled WebGPU/WASM neural super-resolution with edge-feathering, noise &amp; artifact reduction, and alpha preservation.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {caps && (
            <Badge variant={caps.hasWebGPU ? 'success' : 'secondary'}>
              <Cpu className="h-3 w-3" />
              {caps.hasWebGPU ? 'WebGPU Active' : 'WASM Fallback'}
            </Badge>
          )}
          {items.length > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={resetAll} disabled={isProcessing}>
              <RotateCcw className="h-3.5 w-3.5" />
              Clear Queue
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <Dropzone
          accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
          multiple
          title="Drop images to AI upscale & restore"
          subtitle="Supports PNG (including transparency), JPG, JPEG, and WebP. Large images process automatically with overlapping seam-free tiles."
          formatsLabel="PNG · JPG · JPEG · WEBP · BATCH SUPPORTED"
          onFilesSelected={(files) => void handleFilesSelected(files)}
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.35fr)_minmax(0,0.95fr)] min-w-0">
          {/* Left column: Queue + Preview Comparison + Actions */}
          <div className="space-y-4 min-w-0">
            {/* Queue selector bar */}
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-sm">
                    Image Queue ({items.length})
                  </CardTitle>
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex min-h-[44px] sm:min-h-0 sm:h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#292938] bg-[#191924] px-3 text-xs font-medium text-[#F8F8FC] hover:border-[#8B5CF6]/50">
                      <FileImage className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      Add More
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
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
                      <Button
                        type="button"
                        size="sm"
                        onClick={() => void processAll()}
                        disabled={isProcessing}
                      >
                        {isProcessing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                        Upscale All ({items.length})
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
              <CardContent className="space-y-2 max-h-56 overflow-y-auto">
                {items.map((item) => {
                  const active = selectedItem?.id === item.id;
                  return (
                    <div
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2 text-xs transition-colors cursor-pointer ${
                        active
                          ? 'border-[#8B5CF6]/60 bg-[#8B5CF6]/10'
                          : 'border-[#292938] bg-[#0e0e15] hover:bg-[#161622]'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium text-[#F8F8FC]">
                          {item.decoded.filename}
                        </p>
                        <p className="font-mono text-[11px] text-[#9999AA]">
                          {item.decoded.width}×{item.decoded.height}
                          {item.result
                            ? ` → ${item.result.outputWidth}×${item.result.outputHeight} (${formatBytes(item.result.outputSizeBytes)})`
                            : ` · ${formatBytes(item.file.size)}${item.decoded.hasAlpha ? ' · Alpha' : ''}`}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <Badge
                          variant={
                            item.status === 'done'
                              ? 'success'
                              : item.status === 'error'
                                ? 'danger'
                                : item.status === 'processing'
                                  ? 'blue'
                                  : 'secondary'
                          }
                        >
                          {item.status === 'done'
                            ? 'Ready'
                            : item.status === 'error'
                              ? 'Error'
                              : item.status === 'processing'
                                ? 'Running'
                                : 'Queued'}
                        </Badge>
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
                  );
                })}
              </CardContent>
            </Card>

            {/* Before/After Interactive Comparison */}
            {selectedItem && (
              <BeforeAfterViewer
                beforeUrl={selectedItem.decoded.originalUrl}
                afterUrl={selectedItem.result?.previewUrl ?? null}
                width={selectedItem.result?.outputWidth ?? selectedItem.decoded.width}
                height={selectedItem.result?.outputHeight ?? selectedItem.decoded.height}
                beforeLabel={`Original (${selectedItem.decoded.width}×${selectedItem.decoded.height})`}
                afterLabel={
                  selectedItem.result
                    ? `AI Upscaled (${selectedItem.result.outputWidth}×${selectedItem.result.outputHeight})`
                    : 'Upscaled Preview'
                }
              />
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

          {/* Right column: Scale, Restoration Sliders & Shared Export Settings */}
          <div className="space-y-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Upscale &amp; Restoration Controls</CardTitle>
                <CardDescription>
                  Select neural upscale factor and pre/post restoration strength. Aspect ratio and original colors stay untouched.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-5">
                {/* Factor selector */}
                <div className="space-y-2">
                  <label className="block text-xs font-medium text-[#9999AA]">
                    Scale Mode
                  </label>
                  <div className="grid grid-cols-3 gap-2">
                    {([1, 2, 4] as const).map((factor) => {
                      const active = scaleFactor === factor;
                      return (
                        <button
                          key={factor}
                          type="button"
                          onClick={() => setScaleFactor(factor)}
                          className={`rounded-xl border px-3 py-2.5 text-left transition-all cursor-pointer ${
                            active
                              ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                              : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:border-[#3f3f58] hover:text-[#F8F8FC]'
                          }`}
                        >
                          <span className="block text-sm font-semibold">
                            {factor === 1 ? '1× Enhance' : `${factor}× Upscale`}
                          </span>
                          <span className="block text-[10px] opacity-80">
                            {factor === 1
                              ? 'Native resolution restore'
                              : factor === 2
                                ? 'SPAN v2 · Balanced speed'
                                : 'Real-ESRGAN v3 · Ultra'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {feasibility && !feasibility.allowed && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      Hardware Limit Warning
                    </div>
                    <p>{feasibility.reason}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setScaleFactor(feasibility.recommendedScale)}
                      className="h-7 text-[11px]"
                    >
                      Switch to Safe {feasibility.recommendedScale}× Mode
                    </Button>
                  </div>
                )}

                {feasibility?.warning && (
                  <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>{feasibility.warning}</span>
                  </div>
                )}

                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#9999AA]">Noise Reduction</span>
                      <span className="font-mono text-[#F8F8FC]">{noiseReduction}%</span>
                    </div>
                    <Slider
                      value={[noiseReduction]}
                      min={0}
                      max={100}
                      step={5}
                      onValueChange={(v) => setNoiseReduction(v[0] ?? 20)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#9999AA]">Compression Artifact Cleanup</span>
                      <span className="font-mono text-[#F8F8FC]">{artifactReduction}%</span>
                    </div>
                    <Slider
                      value={[artifactReduction]}
                      min={0}
                      max={100}
                      step={5}
                      onValueChange={(v) => setArtifactReduction(v[0] ?? 35)}
                    />
                  </div>

                  <div className="space-y-1.5">
                    <div className="flex justify-between text-xs">
                      <span className="text-[#9999AA]">Detail Enhancement (Anti-Halo Guarded)</span>
                      <span className="font-mono text-[#F8F8FC]">{detailEnhancement}%</span>
                    </div>
                    <Slider
                      value={[detailEnhancement]}
                      min={0}
                      max={100}
                      step={5}
                      onValueChange={(v) => setDetailEnhancement(v[0] ?? 30)}
                    />
                  </div>
                </div>
              </CardContent>
            </Card>

            <SharedExportSettingsPanel
              mediaKind="image"
              imageFormat={exportFormat}
              onImageFormatChange={setExportFormat}
              resolvedImageMime={resolvedMime}
              qualityTier={qualityTier}
              onQualityTierChange={setQualityTier}
              metrics={
                selectedItem
                  ? {
                      originalSizeBytes: selectedItem.file.size,
                      estimatedOutputSizeLabel: estimateUpscaledOutputSize(
                        selectedItem.decoded,
                        buildOptions()
                      ),
                      actualOutputSizeBytes: selectedItem.result?.outputSizeBytes,
                      originalDimensions: `${selectedItem.decoded.width}×${selectedItem.decoded.height}`,
                      outputDimensions: `${selectedItem.decoded.width * scaleFactor}×${selectedItem.decoded.height * scaleFactor}`,
                      processingTimeMs: selectedItem.result?.processingTimeMs,
                      isLossless: selectedItem.result?.isLossless,
                    }
                  : undefined
              }
            />

            {isProcessing && workerProgress && (
              <Card>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#F8F8FC]">{workerProgress.message}</span>
                    <span className="font-mono text-[#D8C7FF]">{workerProgress.progressPct}%</span>
                  </div>
                  <Progress value={workerProgress.progressPct} />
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
                  disabled={isProcessing || (feasibility ? !feasibility.allowed : false)}
                  onClick={() => void processSingle(selectedItem)}
                >
                  {isProcessing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  {selectedItem.result ? 'Re-run AI Upscale' : `Upscale Image (${scaleFactor}×)`}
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
                  {selectedItem.result.modelName} · {selectedItem.result.provider.toUpperCase()} ·{' '}
                  {selectedItem.result.tileCount} seamless tiles ({selectedItem.result.tileSize}px) ·{' '}
                  {selectedItem.decoded.hasAlpha
                    ? selectedItem.result.transparencyPreserved
                      ? 'Alpha preserved'
                      : 'Flattened onto matte'
                    : 'RGB color intact'}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
