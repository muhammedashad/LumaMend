import * as React from 'react';
import JSZip from 'jszip';
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  ChevronDown,
  Cpu,
  Download,
  FileVideo,
  Gauge,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  detectHardwareCapabilities,
  evaluateUpscaleFeasibility,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from '@/engine/capabilities';
import type { ExportQualityTier } from '@/engine/imageCodec';
import {
  PERFORMANCE_MODE_CONFIGS,
  type VideoUpscalePerformanceMode,
} from '@/engine/neuralTiledUpscaler';
import {
  inspectVideoForEnhancement,
  resolveAspectPreservedVideoSize,
  type EnhancedVideoProgress,
  type EnhancedVideoSourceInfo,
  type VideoResolutionPreset,
  type VideoStageKey,
} from '@/engine/videoEnhancementShared';
import { runVideoUpscaleJob, type UpscaledVideoResult } from '@/engine/videoUpscalerEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { SharedExportSettingsPanel } from '@/components/studio/SharedExportSettingsPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { formatBytes, formatDuration, triggerValidatedDownload } from '@/lib/utils';

interface VideoUpscaleQueueItem {
  id: string;
  file: File;
  meta: EnhancedVideoSourceInfo;
  originalUrl: string;
  status: 'ready' | 'processing' | 'done' | 'error';
  result?: UpscaledVideoResult;
  error?: string;
}

export function VideoUpscalerView() {
  const [items, setItems] = React.useState<VideoUpscaleQueueItem[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [caps, setCaps] = React.useState<HardwareCapabilityProfile | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [isInspecting, setIsInspecting] = React.useState(false);

  const [scaleFactor, setScaleFactor] = React.useState<1 | 2 | 4>(2);
  const [resolutionPreset, setResolutionPreset] = React.useState<VideoResolutionPreset>('2x');
  const [codecChoice, setCodecChoice] = React.useState<VideoEncoderChoice>('h264');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [performanceMode, setPerformanceMode] = React.useState<VideoUpscalePerformanceMode>('balanced');
  const [temporalStrengthPct, setTemporalStrengthPct] = React.useState(35);
  const [preserveAudioPassthrough, setPreserveAudioPassthrough] = React.useState(true);
  const [showMobileExportPanel, setShowMobileExportPanel] = React.useState(false);

  const [isProcessing, setIsProcessing] = React.useState(false);
  const [progress, setProgress] = React.useState<EnhancedVideoProgress | null>(null);
  const cancelRef = React.useRef<(() => void) | null>(null);
  const [zipBusy, setZipBusy] = React.useState(false);

  const itemsRef = React.useRef<VideoUpscaleQueueItem[]>([]);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  React.useEffect(() => {
    void detectHardwareCapabilities().then(setCaps);
    return () => {
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.originalUrl);
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
      }
    };
  }, []);

  const selectedItem = items.find((i) => i.id === selectedId) ?? items[0] ?? null;

  const targetDims = selectedItem
    ? resolutionPreset === 'original' || resolutionPreset === '2x' || resolutionPreset === '4x'
      ? resolveAspectPreservedVideoSize(
          selectedItem.meta.width,
          selectedItem.meta.height,
          scaleFactor === 1 ? 'original' : scaleFactor === 2 ? '2x' : '4x'
        )
      : resolveAspectPreservedVideoSize(
          selectedItem.meta.width,
          selectedItem.meta.height,
          resolutionPreset
        )
    : null;

  const effectiveScale: 1 | 2 | 4 =
    selectedItem && targetDims
      ? targetDims.width / selectedItem.meta.width >= 3.2
        ? 4
        : targetDims.width / selectedItem.meta.width >= 1.5
          ? 2
          : 1
      : scaleFactor;

  const feasibility =
    selectedItem && caps
      ? evaluateUpscaleFeasibility(
          'video',
          selectedItem.meta.width,
          selectedItem.meta.height,
          effectiveScale,
          caps
        )
      : null;

  const handleFilesSelected = async (files: File[]) => {
    setErrorMsg(null);
    setIsInspecting(true);
    const added: VideoUpscaleQueueItem[] = [];
    try {
      for (const file of files) {
        try {
          const meta = await inspectVideoForEnhancement(file);
          added.push({
            id: `${file.name}-${file.size}-${crypto.randomUUID()}`,
            file,
            meta,
            originalUrl: URL.createObjectURL(file),
            status: 'ready',
          });
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : `Failed to inspect "${file.name}".`);
        }
      }
      if (added.length > 0) {
        setItems((prev) => [...prev, ...added]);
        if (!selectedId) setSelectedId(added[0].id);
      }
    } finally {
      setIsInspecting(false);
    }
  };

  const handleScaleSelect = (scale: 1 | 2 | 4) => {
    setScaleFactor(scale);
    setResolutionPreset(scale === 1 ? 'original' : scale === 2 ? '2x' : '4x');
  };

  const runSingle = async (item: VideoUpscaleQueueItem) => {
    setIsProcessing(true);
    setErrorMsg(null);
    setItems((prev) =>
      prev.map((it) => (it.id === item.id ? { ...it, status: 'processing', error: undefined } : it))
    );
    try {
      const res = await runVideoUpscaleJob(
        item.file,
        item.meta,
        {
          scaleFactor: effectiveScale,
          resolutionPreset,
          codecChoice,
          qualityTier,
          useNeuralPerFrame: performanceMode !== 'fast',
          performanceMode,
          temporalStrength: temporalStrengthPct / 100,
          preserveSourceFps: true,
          preserveAudioPassthrough,
        },
        caps ?? undefined,
        {
          onProgress: (p) => setProgress(p),
          onCancelReady: (fn) => {
            cancelRef.current = fn;
          },
        }
      );
      setItems((prev) =>
        prev.map((it) => {
          if (it.id !== item.id) return it;
          if (it.result?.url) URL.revokeObjectURL(it.result.url);
          return { ...it, status: 'done', result: res };
        })
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'AI video upscaling failed.';
      setErrorMsg(msg);
      setItems((prev) =>
        prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it))
      );
    } finally {
      cancelRef.current = null;
      setIsProcessing(false);
    }
  };

  const runAll = async () => {
    setIsProcessing(true);
    setErrorMsg(null);
    for (const item of itemsRef.current) {
      setSelectedId(item.id);
      await runSingle(item);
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
      triggerValidatedDownload(blob, `lumamend_upscaled_videos_${Date.now()}.zip`);
    } finally {
      setZipBusy(false);
    }
  };

  const resetAll = () => {
    cancelRef.current?.();
    for (const item of items) {
      URL.revokeObjectURL(item.originalUrl);
      if (item.result?.url) URL.revokeObjectURL(item.result.url);
    }
    setItems([]);
    setSelectedId(null);
    setErrorMsg(null);
    setProgress(null);
  };

  const completedCount = items.filter((i) => i.status === 'done').length;

  const activeProvider =
    progress?.executionProvider ??
    selectedItem?.result?.executionProvider ??
    (caps ? (caps.hasWebGPU ? 'webgpu' : 'wasm') : null);
  const activeHwEncoder =
    progress?.hardwareVideoEncoder ??
    selectedItem?.result?.hardwareVideoEncoder ??
    caps?.hasHardwareVideoEncoder ??
    false;

  const stageSteps: Array<{ key: VideoStageKey; label: string }> = [
    { key: 'loading-model', label: 'Model' },
    { key: 'decoding', label: 'Decode' },
    { key: 'ai-upscaling', label: 'AI Upscale' },
    { key: 'encoding', label: 'Encode' },
    { key: 'muxing-audio', label: 'Audio Mux' },
    { key: 'finalizing', label: 'Validate' },
  ];
  const activeStageIdx = progress?.stageKey
    ? stageSteps.findIndex((s) => s.key === progress.stageKey)
    : -1;
  const pctValue = progress
    ? Math.max(0, Math.min(100, Math.round(progress.progress <= 1 ? progress.progress * 100 : progress.progress)))
    : 0;

  return (
    <div className="space-y-5 min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold tracking-tight text-[#F8F8FC]">
              AI Video Upscaler
            </h1>
            <Badge variant="blue">WebCodecs + Temporal Stabilizer</Badge>
          </div>
          <p className="mt-1 text-xs sm:text-sm text-[#9999AA]">
            Hardware-adaptive neural super-resolution with scene-cut aware temporal anti-flicker stabilization, preserved FPS, and original audio.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeProvider && (
            <Badge variant={activeProvider === 'webgpu' ? 'success' : 'secondary'}>
              <Cpu className="h-3 w-3" />
              {activeProvider === 'webgpu'
                ? 'GPU Accelerated'
                : activeProvider === 'direct'
                  ? 'Direct GPU/SIMD'
                  : 'CPU Processing'}
            </Badge>
          )}
          {caps && (
            <Badge variant={activeHwEncoder ? 'success' : 'secondary'}>
              {activeHwEncoder ? 'Hardware Video Encoding' : 'WebCodecs Video Encoding'}
            </Badge>
          )}
          {items.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-[44px] sm:min-h-0"
              onClick={resetAll}
              disabled={isProcessing}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Clear Queue
            </Button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="space-y-3">
          <Dropzone
            accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
            multiple
            title="Drop MP4 or WebM videos to AI upscale"
            subtitle="Supports 1× restoration, 2× SPAN super-resolution, and 4× Real-ESRGAN where GPU & device memory permit."
            formatsLabel="MP4 · WEBM · MOV · BATCH SUPPORTED"
            onFilesSelected={(files) => void handleFilesSelected(files)}
          />
          {isInspecting && (
            <div className="flex items-center gap-2 text-xs text-[#C3CAFF]">
              <Loader2 className="h-4 w-4 animate-spin" />
              Reading container streams &amp; decoding inspection frame...
            </div>
          )}
          {errorMsg && (
            <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
              {errorMsg}
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-5 xl:grid-cols-[1.35fr_0.95fr] min-w-0">
          <div className="flex flex-col gap-4 min-w-0">
            <Card className="order-2 xl:order-1 min-w-0">
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="text-sm">Video Batch Queue ({items.length})</CardTitle>
                  <div className="flex flex-wrap gap-2">
                    <label className="inline-flex min-h-[44px] sm:min-h-[34px] sm:h-8 cursor-pointer items-center gap-1.5 rounded-lg border border-[#292938] bg-[#191924] px-3 text-xs font-medium text-[#F8F8FC] hover:border-[#6D7CFF]/50">
                      <FileVideo className="h-3.5 w-3.5 text-[#6D7CFF]" />
                      Add Video
                      <input
                        type="file"
                        accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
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
                        className="min-h-[44px] sm:min-h-0"
                        onClick={() => void runAll()}
                        disabled={isProcessing}
                      >
                        Upscale All ({items.length})
                      </Button>
                    )}
                    {completedCount > 0 && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="min-h-[44px] sm:min-h-0"
                        onClick={() => void handleDownloadZip()}
                        disabled={zipBusy}
                      >
                        <Archive className="h-3.5 w-3.5 text-[#6D7CFF]" />
                        {zipBusy ? 'Zipping...' : `Download ZIP (${completedCount})`}
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-2 max-h-48 overflow-y-auto">
                {items.map((item) => (
                  <div
                    key={item.id}
                    onClick={() => setSelectedId(item.id)}
                    className={`flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 text-xs cursor-pointer ${
                      selectedItem?.id === item.id
                        ? 'border-[#6D7CFF]/60 bg-[#6D7CFF]/10'
                        : 'border-[#292938] bg-[#0e0e15]'
                    }`}
                  >
                    <div className="min-w-0">
                      <p className="truncate font-medium text-[#F8F8FC]">{item.meta.filename}</p>
                      <p className="font-mono text-[11px] text-[#9999AA]">
                        {item.meta.width}×{item.meta.height} · {item.meta.fps} fps · {formatDuration(item.meta.durationSeconds)}
                        {item.result ? ` → ${item.result.outputWidth}×${item.result.outputHeight}` : ''}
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
                          <Download className="h-3.5 w-3.5" />
                        </Button>
                      )}
                      <button
                        type="button"
                        aria-label="Remove video"
                        onClick={(e) => {
                          e.stopPropagation();
                          URL.revokeObjectURL(item.originalUrl);
                          if (item.result?.url) URL.revokeObjectURL(item.result.url);
                          setItems((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                        className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 items-center justify-center rounded text-[#9999AA] hover:text-rose-400"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Video Preview Comparison (Rendered first on mobile for immediate inspection) */}
            {selectedItem && (
              <Card className="order-1 xl:order-2 min-w-0">
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Video Comparison &amp; Playback</CardTitle>
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-2 min-w-0">
                  <div className="space-y-1.5 min-w-0">
                    <span className="block text-xs text-[#9999AA]">
                      Original ({selectedItem.meta.width}×{selectedItem.meta.height} · {selectedItem.meta.fps} fps)
                    </span>
                    <video
                      src={selectedItem.originalUrl}
                      controls
                      className="max-h-72 w-full rounded-xl border border-[#292938] bg-black"
                    />
                  </div>
                  <div className="space-y-1.5 min-w-0">
                    <span className="block text-xs text-[#C3CAFF]">
                      {selectedItem.result
                        ? `Upscaled (${selectedItem.result.outputWidth}×${selectedItem.result.outputHeight} · ${selectedItem.result.outputFps} fps)`
                        : 'Upscaled Output (Run job to preview)'}
                    </span>
                    {selectedItem.result ? (
                      <video
                        src={selectedItem.result.url}
                        controls
                        className="max-h-72 w-full rounded-xl border border-[#6D7CFF]/45 bg-black"
                      />
                    ) : (
                      <div className="flex h-44 sm:h-52 items-center justify-center rounded-xl border border-dashed border-[#292938] bg-[#0b0b10] p-4 text-center text-xs text-[#9999AA]">
                        Processed video will appear here after container validation completes
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {selectedItem?.result && (
              <div className="order-3 space-y-2">
                <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>
                    {selectedItem.result.outputWidth}×{selectedItem.result.outputHeight} ·{' '}
                    {selectedItem.result.outputFps} fps · Audio:{' '}
                    {selectedItem.result.hasAudioOutput
                      ? `Preserved (Sync Δ ${selectedItem.result.audioSyncDeltaSeconds ?? 0}s)`
                      : 'No audio'}{' '}
                    · Temporal flicker reduction: {selectedItem.result.flickerSuppressionPercent}% (Scene cuts detected: {selectedItem.result.sceneCutsDetected})
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 rounded-xl border border-[#292938] bg-[#0e0e15] p-2.5 text-[11px]">
                  <div>
                    <span className="block text-[#9999AA]">Model Init</span>
                    <span className="font-mono text-[#F8F8FC]">
                      {((selectedItem.result.timings.modelInitMs + selectedItem.result.timings.modelWarmupMs) / 1000).toFixed(2)}s
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#9999AA]">Decode</span>
                    <span className="font-mono text-[#F8F8FC]">
                      {(selectedItem.result.timings.decodeMs / 1000).toFixed(2)}s
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#9999AA]">AI Inference</span>
                    <span className="font-mono text-[#C3CAFF]">
                      {(selectedItem.result.timings.aiInferenceMs / 1000).toFixed(2)}s
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#9999AA]">Encode</span>
                    <span className="font-mono text-[#F8F8FC]">
                      {(selectedItem.result.timings.encodeMs / 1000).toFixed(2)}s
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#9999AA]">Audio Mux</span>
                    <span className="font-mono text-[#F8F8FC]">
                      {(selectedItem.result.timings.audioMuxMs / 1000).toFixed(2)}s
                    </span>
                  </div>
                  <div>
                    <span className="block text-[#9999AA]">Total / Verify</span>
                    <span className="font-mono text-emerald-300">
                      {(selectedItem.result.timings.totalMs / 1000).toFixed(2)}s
                    </span>
                  </div>
                </div>
              </div>
            )}

            {selectedItem?.result?.warnings.map((w, i) => (
              <div
                key={i}
                className="order-4 flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{w}</span>
              </div>
            ))}
          </div>

          <div className="space-y-4 min-w-0">
            <Card className="min-w-0">
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Video Enhancement &amp; Performance Mode</CardTitle>
                <CardDescription>
                  Select upscale factor, processing speed mode, or target resolution with locked aspect ratio.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <label className="flex items-center gap-1.5 text-xs font-medium text-[#9999AA]">
                    <Gauge className="h-3.5 w-3.5 text-[#6D7CFF]" />
                    Processing Performance Mode
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {(['fast', 'balanced', 'quality'] as const).map((mKey) => {
                      const cfg = PERFORMANCE_MODE_CONFIGS[mKey];
                      const active = performanceMode === mKey;
                      return (
                        <button
                          key={mKey}
                          type="button"
                          onClick={() => setPerformanceMode(mKey)}
                          className={`min-h-[44px] rounded-xl border px-3 py-2 text-left cursor-pointer transition-colors ${
                            active
                              ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                              : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:border-[#6D7CFF]/40'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-xs font-semibold text-[#F8F8FC]">{cfg.label}</span>
                            <span className="text-[10px] font-medium text-[#C3CAFF]">{cfg.badge}</span>
                          </div>
                          <span className="mt-0.5 block text-[10px] leading-snug text-[#9999AA]">
                            {mKey === 'fast'
                              ? 'Catmull-CAS + Temporal'
                              : mKey === 'balanced'
                                ? 'Keyframes + motion tile AI'
                                : '100% per-frame AI tiles'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-[#9999AA]">
                    {PERFORMANCE_MODE_CONFIGS[performanceMode].summary}
                  </p>
                </div>

                <div className="grid grid-cols-3 gap-2">
                  {([1, 2, 4] as const).map((factor) => {
                    const active = scaleFactor === factor && ['original', '2x', '4x'].includes(resolutionPreset);
                    return (
                      <button
                        key={factor}
                        type="button"
                        onClick={() => handleScaleSelect(factor)}
                        className={`min-h-[44px] rounded-xl border px-3 py-2 text-left cursor-pointer ${
                          active
                            ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        <span className="block text-sm font-semibold">
                          {factor === 1 ? '1× Enhance' : `${factor}× Upscale`}
                        </span>
                        <span className="block text-[10px] opacity-80">
                          {factor === 4 ? 'Real-ESRGAN 4×' : factor === 2 ? 'SPAN neural 2×' : 'Temporal + SSAA'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-1.5">
                  <label className="block text-xs font-medium text-[#9999AA]">
                    Output Resolution Preset (Aspect Ratio Locked)
                  </label>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    {(
                      [
                        { id: '2x', label: '2× Native' },
                        { id: '1080p', label: '1080p HD' },
                        { id: '1440p', label: '1440p QHD' },
                        { id: '2160p', label: '4K UHD' },
                        { id: 'original', label: '1× Native' },
                        { id: '4x', label: '4× Native' },
                      ] as const
                    ).map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => {
                          setResolutionPreset(preset.id);
                          if (preset.id === 'original') setScaleFactor(1);
                          else if (preset.id === '4x') setScaleFactor(4);
                          else setScaleFactor(2);
                        }}
                        className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                          resolutionPreset === preset.id
                            ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {feasibility && !feasibility.allowed && (
                  <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200 space-y-2">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      4× / Device Memory Guardrail
                    </div>
                    <p>{feasibility.reason}</p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => handleScaleSelect(feasibility.recommendedScale)}
                      className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
                    >
                      Switch to Safe {feasibility.recommendedScale}× Setting
                    </Button>
                  </div>
                )}

                {feasibility?.allowed && feasibility.warning && (
                  <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200 space-y-1.5">
                    <div className="flex items-center gap-1.5 font-semibold">
                      <AlertTriangle className="h-4 w-4 shrink-0" />
                      {effectiveScale === 4 ? '4× Resource Warning' : 'Hardware Acceleration Notice'}
                    </div>
                    <p>{feasibility.warning}</p>
                  </div>
                )}

                <div className="space-y-1.5">
                  <div className="flex justify-between text-xs">
                    <span className="text-[#9999AA]">Temporal Anti-Flicker Stabilization</span>
                    <span className="font-mono text-[#F8F8FC]">{temporalStrengthPct}%</span>
                  </div>
                  <Slider
                    value={[temporalStrengthPct]}
                    min={0}
                    max={60}
                    step={5}
                    onValueChange={(v) => setTemporalStrengthPct(v[0] ?? 35)}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 rounded-xl border border-[#292938] bg-[#0d0d14] px-3 py-2.5 min-h-[44px]">
                  <div className="min-w-0">
                    <span className="block text-xs font-medium text-[#F8F8FC]">
                      Preserve Original Audio Track
                    </span>
                    <span className="block text-[10px] text-[#9999AA]">
                      Direct stream copy whenever compatible with container.
                    </span>
                  </div>
                  <Switch
                    checked={preserveAudioPassthrough}
                    onCheckedChange={setPreserveAudioPassthrough}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Collapsible on mobile to keep controls compact; always expanded on desktop xl+ */}
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowMobileExportPanel((v) => !v)}
                className="flex xl:hidden w-full min-h-[44px] items-center justify-between rounded-xl border border-[#292938] bg-[#12121A]/90 px-4 py-2.5 text-xs font-semibold text-[#F8F8FC]"
                aria-expanded={showMobileExportPanel}
              >
                <span>Codec, Quality &amp; Export Settings ({codecChoice.toUpperCase()})</span>
                <ChevronDown
                  className={`h-4 w-4 transition-transform ${showMobileExportPanel ? 'rotate-180' : ''}`}
                />
              </button>
              <div className={showMobileExportPanel ? 'block' : 'hidden xl:block'}>
                <SharedExportSettingsPanel
                  mediaKind="video"
                  videoCodec={codecChoice}
                  onVideoCodecChange={setCodecChoice}
                  capabilities={caps}
                  qualityTier={qualityTier}
                  onQualityTierChange={setQualityTier}
                  metrics={
                    selectedItem && targetDims
                      ? {
                          originalSizeBytes: selectedItem.meta.fileSizeBytes,
                          estimatedOutputSizeLabel: selectedItem.result
                            ? formatBytes(selectedItem.result.outputSizeBytes)
                            : 'Auto by codec',
                          actualOutputSizeBytes: selectedItem.result?.outputSizeBytes,
                          originalDimensions: `${selectedItem.meta.width}×${selectedItem.meta.height}`,
                          outputDimensions: `${targetDims.width}×${targetDims.height}`,
                          processingTimeMs: selectedItem.result?.processingTimeMs,
                          isLossless: false,
                        }
                      : undefined
                  }
                />
              </div>
            </div>

            {isProcessing && progress && (
              <Card>
                <CardContent className="p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-medium text-[#F8F8FC]">{progress.stageLabel}</span>
                    <span className="font-mono text-[#C3CAFF]">
                      {pctValue}%
                      {progress.processingFps > 0 ? ` · ${progress.processingFps} fps` : ''}
                      {progress.etaSeconds !== null && progress.processedFrames >= 2
                        ? ` · ETA ${formatDuration(progress.etaSeconds)}`
                        : ' · Estimating ETA…'}
                    </span>
                  </div>
                  <Progress value={pctValue} />
                  <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 text-[10px]">
                    {stageSteps.map((step, sIdx) => {
                      const state =
                        activeStageIdx > sIdx
                          ? 'done'
                          : activeStageIdx === sIdx
                            ? 'active'
                            : 'pending';
                      return (
                        <div
                          key={step.key}
                          className={`rounded-md border px-1.5 py-1 text-center font-medium truncate ${
                            state === 'done'
                              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
                              : state === 'active'
                                ? 'border-[#6D7CFF]/60 bg-[#6D7CFF]/15 text-[#F8F8FC]'
                                : 'border-[#292938] bg-[#0e0e15] text-[#7c7c8d]'
                          }`}
                        >
                          {step.label}
                        </div>
                      );
                    })}
                  </div>
                </CardContent>
              </Card>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            {selectedItem && (
              <div className="flex flex-col sm:flex-row flex-wrap gap-3">
                <Button
                  type="button"
                  size="lg"
                  className="w-full sm:w-auto sm:flex-1 min-h-[44px]"
                  disabled={isProcessing || (feasibility ? !feasibility.allowed : false)}
                  onClick={() => void runSingle(selectedItem)}
                >
                  {isProcessing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  {isProcessing ? 'Processing Video...' : 'Upscale & Stabilize Video'}
                </Button>

                {isProcessing && (
                  <Button
                    type="button"
                    size="lg"
                    variant="outline"
                    className="w-full sm:w-auto min-h-[44px]"
                    onClick={() => cancelRef.current?.()}
                  >
                    Cancel
                  </Button>
                )}

                {selectedItem.result && (
                  <Button
                    type="button"
                    size="lg"
                    variant="secondary"
                    className="w-full sm:w-auto min-h-[44px]"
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
          </div>
        </div>
      )}
    </div>
  );
}
