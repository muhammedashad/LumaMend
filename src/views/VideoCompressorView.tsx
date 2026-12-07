import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Download,
  Loader2,
  Minimize2,
  RotateCcw,
} from 'lucide-react';
import {
  detectHardwareCapabilities,
  type HardwareCapabilityProfile,
  type VideoEncoderChoice,
} from '@/engine/capabilities';
import type { ExportQualityTier } from '@/engine/imageCodec';
import {
  runVideoCompressJob,
  type CompressedVideoResult,
  type VideoCompressOptions,
} from '@/engine/videoCompressorEngine';
import {
  buildEnhancedVideoPlan,
  inspectVideoForEnhancement,
  resolveAspectPreservedVideoSize,
  type AudioHandlingMode,
  type EnhancedVideoProgress,
  type EnhancedVideoSourceInfo,
  type VideoResolutionPreset,
} from '@/engine/videoEnhancementShared';
import { Dropzone } from '@/components/studio/Dropzone';
import { SharedExportSettingsPanel } from '@/components/studio/SharedExportSettingsPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { formatBytes, formatDuration, triggerValidatedDownload } from '@/lib/utils';

export function VideoCompressorView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [meta, setMeta] = React.useState<EnhancedVideoSourceInfo | null>(null);
  const [originalUrl, setOriginalUrl] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<CompressedVideoResult | null>(null);
  const [caps, setCaps] = React.useState<HardwareCapabilityProfile | null>(null);
  const [estimatedBytes, setEstimatedBytes] = React.useState<number | null>(null);

  const [codecChoice, setCodecChoice] = React.useState<VideoEncoderChoice>('h264');
  const [rateMode, setRateMode] = React.useState<'constant-quality' | 'target-size'>('constant-quality');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [targetSizeValue, setTargetSizeValue] = React.useState(5);
  const [targetSizeUnit, setTargetSizeUnit] = React.useState<'KB' | 'MB'>('MB');
  const [resolutionPreset, setResolutionPreset] = React.useState<VideoResolutionPreset>('original');
  const [preserveSourceFps, setPreserveSourceFps] = React.useState(true);
  const [audioMode, setAudioMode] = React.useState<AudioHandlingMode>('copy');
  const [audioBitrateKbps, setAudioBitrateKbps] = React.useState<96 | 128 | 192>(128);

  const [isInspecting, setIsInspecting] = React.useState(false);
  const [isCompressing, setIsCompressing] = React.useState(false);
  const [progress, setProgress] = React.useState<EnhancedVideoProgress | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const cancelRef = React.useRef<(() => void) | null>(null);

  const urlsRef = React.useRef<{ orig: string | null; out: string | null }>({ orig: null, out: null });
  React.useEffect(() => {
    urlsRef.current = { orig: originalUrl, out: result?.url ?? null };
  }, [originalUrl, result]);

  React.useEffect(() => {
    void detectHardwareCapabilities().then(setCaps);
    return () => {
      if (urlsRef.current.orig) URL.revokeObjectURL(urlsRef.current.orig);
      if (urlsRef.current.out) URL.revokeObjectURL(urlsRef.current.out);
    };
  }, []);

  const targetDims = React.useMemo(() => {
    if (!meta) return null;
    const dims = resolveAspectPreservedVideoSize(meta.width, meta.height, resolutionPreset);
    if (resolutionPreset !== 'original' && dims.width > meta.width) {
      return { width: meta.width, height: meta.height };
    }
    return dims;
  }, [meta, resolutionPreset]);

  React.useEffect(() => {
    if (!meta || !caps || !targetDims) return;
    let active = true;
    const targetBytes =
      rateMode === 'target-size'
        ? Math.max(
            32_768,
            Math.round(targetSizeValue * (targetSizeUnit === 'MB' ? 1024 * 1024 : 1024))
          )
        : undefined;
    void buildEnhancedVideoPlan({
      meta,
      codecChoice,
      qualityTier,
      targetWidth: targetDims.width,
      targetHeight: targetDims.height,
      preserveSourceFps,
      rateMode,
      targetFileSizeBytes: targetBytes,
      audioMode,
      audioBitrateKbps,
      capabilities: caps,
    })
      .then((plan) => {
        if (active) setEstimatedBytes(plan.estimatedOutputBytes);
      })
      .catch(() => {
        if (active) setEstimatedBytes(null);
      });
    return () => {
      active = false;
    };
  }, [
    meta,
    caps,
    targetDims,
    codecChoice,
    qualityTier,
    preserveSourceFps,
    rateMode,
    targetSizeValue,
    targetSizeUnit,
    audioMode,
    audioBitrateKbps,
  ]);

  const handleFileSelected = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    setFile(f);
    setOriginalUrl(URL.createObjectURL(f));
    setIsInspecting(true);
    try {
      const inspected = await inspectVideoForEnhancement(f);
      setMeta(inspected);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to inspect video file.');
      setMeta(null);
    } finally {
      setIsInspecting(false);
    }
  };

  const handleCompress = async () => {
    if (!file || !meta) return;
    setIsCompressing(true);
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    try {
      const opts: VideoCompressOptions = {
        codecChoice,
        rateMode,
        qualityTier,
        targetSizeValue,
        targetSizeUnit,
        resolutionPreset,
        preserveSourceFps,
        audioMode,
        audioBitrateKbps,
      };
      const out = await runVideoCompressJob(file, meta, opts, caps ?? undefined, {
        onProgress: (p) => setProgress(p),
        onCancelReady: (fn) => {
          cancelRef.current = fn;
        },
      });
      setResult(out);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Video compression failed.');
    } finally {
      cancelRef.current = null;
      setIsCompressing(false);
    }
  };

  const handleReset = () => {
    cancelRef.current?.();
    if (originalUrl) URL.revokeObjectURL(originalUrl);
    if (result?.url) URL.revokeObjectURL(result.url);
    setFile(null);
    setMeta(null);
    setOriginalUrl(null);
    setResult(null);
    setErrorMsg(null);
    setProgress(null);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
              Smart Video Compressor
            </h1>
            <Badge variant="blue">H.264 · H.265 · AV1 · VP9</Badge>
          </div>
          <p className="mt-1 text-sm text-[#9999AA]">
            Hardware-accelerated WebCodecs + Mediabunny compression with constant-quality or target-size bitrate budgeting and audio preservation.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {caps && (
            <Badge variant={caps.hasWebCodecs ? 'success' : 'danger'}>
              <Cpu className="h-3 w-3" />
              {caps.hasWebCodecs ? 'WebCodecs Ready' : 'WebCodecs Unavailable'}
            </Badge>
          )}
          {file && (
            <Button type="button" variant="outline" size="sm" onClick={handleReset} disabled={isCompressing}>
              <RotateCcw className="h-3.5 w-3.5" />
              New Video
            </Button>
          )}
        </div>
      </div>

      {!file ? (
        <Dropzone
          accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov"
          multiple={false}
          title="Drop MP4, WebM, or MOV video to compress"
          subtitle="Constant-quality default preserves sharpness and original FPS/resolution unless explicitly resized."
          formatsLabel="MP4 · WEBM · MOV · H.264 / H.265 / AV1 / VP9"
          onFilesSelected={(files) => void handleFileSelected(files)}
        />
      ) : (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] min-w-0">
          <div className="space-y-4 min-w-0">
            {isInspecting && (
              <Card>
                <CardContent className="flex items-center gap-2 p-6 text-xs text-[#C3CAFF]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Inspecting container streams, codec parameters, and audio layout...
                </CardContent>
              </Card>
            )}

            {meta && (
              <Card>
                <CardHeader className="pb-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle className="text-sm">Original vs Compressed Video</CardTitle>
                    <span className="font-mono text-xs text-[#9999AA]">
                      {formatDuration(meta.durationSeconds)} · {meta.fps} fps
                    </span>
                  </div>
                </CardHeader>
                <CardContent className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <span className="block text-xs text-[#9999AA]">
                      Original ({formatBytes(meta.fileSizeBytes)} · {meta.width}×{meta.height})
                    </span>
                    {originalUrl && (
                      <video
                        src={originalUrl}
                        controls
                        className="max-h-72 w-full rounded-xl border border-[#292938] bg-black"
                      />
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <span className="block text-xs text-emerald-300">
                      {result
                        ? `Compressed (${formatBytes(result.outputSizeBytes)} · ${
                            result.compressionRatioPercent >= 0
                              ? `-${result.compressionRatioPercent}%`
                              : `+${Math.abs(result.compressionRatioPercent)}%`
                          })`
                        : 'Compressed Output Preview'}
                    </span>
                    {result ? (
                      <video
                        src={result.url}
                        controls
                        className="max-h-72 w-full rounded-xl border border-emerald-500/45 bg-black"
                      />
                    ) : (
                      <div className="flex h-52 items-center justify-center rounded-xl border border-dashed border-[#292938] bg-[#0b0b10] text-xs text-[#9999AA]">
                        Run compression to verify &amp; play output video
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            )}

            {result && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-xs text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span>
                  {formatBytes(result.originalSizeBytes)} → {formatBytes(result.outputSizeBytes)} (
                  {result.compressionRatioPercent >= 0
                    ? `${result.compressionRatioPercent}% reduction`
                    : `+${Math.abs(result.compressionRatioPercent)}%`}
                  ) · {result.outputCodecLabel} · {result.outputWidth}×{result.outputHeight} ·{' '}
                  {result.outputFps} fps · Audio: {result.audioSummary}
                </span>
              </div>
            )}

            {result?.warnings.map((w, i) => (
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
              mediaKind="video"
              videoCodec={codecChoice}
              onVideoCodecChange={setCodecChoice}
              capabilities={caps}
              qualityTier={qualityTier}
              onQualityTierChange={(tier) => {
                setQualityTier(tier);
                setRateMode('constant-quality');
              }}
              qualityTierLockedByTargetSize={rateMode === 'target-size'}
              metrics={
                meta && targetDims
                  ? {
                      originalSizeBytes: meta.fileSizeBytes,
                      estimatedOutputSizeLabel: estimatedBytes ? `~${formatBytes(estimatedBytes)}` : '—',
                      actualOutputSizeBytes: result?.outputSizeBytes,
                      originalDimensions: `${meta.width}×${meta.height}`,
                      outputDimensions: `${targetDims.width}×${targetDims.height}`,
                      processingTimeMs: result?.processingTimeMs,
                      isLossless: false,
                    }
                  : undefined
              }
              extraControls={
                <div className="space-y-4 border-t border-[#292938] pt-3">
                  {/* Rate Mode */}
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[#9999AA]">
                      Bitrate Strategy
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setRateMode('constant-quality')}
                        className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer ${
                          rateMode === 'constant-quality'
                            ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        <span className="block font-semibold">Constant Quality</span>
                        <span className="text-[10px] opacity-80">Recommended default</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setRateMode('target-size')}
                        className={`rounded-xl border px-3 py-2 text-left text-xs cursor-pointer ${
                          rateMode === 'target-size'
                            ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                        }`}
                      >
                        <span className="block font-semibold">Target File Size</span>
                        <span className="text-[10px] opacity-80">Bitrate budget + trial pass</span>
                      </button>
                    </div>

                    {rateMode === 'target-size' && (
                      <div className="flex items-center gap-2 rounded-xl border border-[#292938] bg-[#0d0d14] p-2.5">
                        <span className="text-xs text-[#9999AA]">Target Size:</span>
                        <input
                          type="number"
                          min={50}
                          max={20000}
                          value={targetSizeValue}
                          onChange={(e) => setTargetSizeValue(Math.max(1, Number(e.target.value) || 5))}
                          className="w-24 rounded-lg border border-[#292938] bg-[#12121A] px-2.5 py-1 font-mono text-xs text-[#F8F8FC]"
                        />
                        <div className="flex rounded-lg border border-[#292938] bg-[#12121A] p-0.5 text-xs">
                          {(['KB', 'MB'] as const).map((unit) => (
                            <button
                              key={unit}
                              type="button"
                              onClick={() => setTargetSizeUnit(unit)}
                              className={`rounded px-2 py-0.5 font-mono cursor-pointer ${
                                targetSizeUnit === unit ? 'bg-[#6D7CFF] text-white' : 'text-[#9999AA]'
                              }`}
                            >
                              {unit}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Resolution Preset */}
                  <div className="space-y-1.5">
                    <label className="block text-xs font-medium text-[#9999AA]">
                      Resolution Preset (Never Silently Downscaled)
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'original', label: 'Original' },
                          { id: '2160p', label: '4K (2160p)' },
                          { id: '1440p', label: '1440p' },
                          { id: '1080p', label: '1080p' },
                          { id: '720p', label: '720p' },
                          { id: '480p', label: '480p' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setResolutionPreset(opt.id)}
                          className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                            resolutionPreset === opt.id
                              ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                              : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Audio Controls */}
                  <div className="space-y-2">
                    <label className="block text-xs font-medium text-[#9999AA]">
                      Audio Stream Control
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'copy', label: 'Original Copy' },
                          { id: 'transcode', label: 'Re-encode Audio' },
                          { id: 'mute', label: 'Remove Audio' },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setAudioMode(opt.id)}
                          className={`min-h-[44px] sm:min-h-0 rounded-lg border px-2.5 py-1.5 text-xs cursor-pointer ${
                            audioMode === opt.id
                              ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                              : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>

                    {audioMode === 'transcode' && (
                      <div className="flex items-center gap-2 pt-1">
                        <span className="text-xs text-[#9999AA]">Audio Bitrate:</span>
                        {([96, 128, 192] as const).map((kbps) => (
                          <button
                            key={kbps}
                            type="button"
                            onClick={() => setAudioBitrateKbps(kbps)}
                            className={`rounded-md border px-2 py-1 font-mono text-xs cursor-pointer ${
                              audioBitrateKbps === kbps
                                ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC]'
                                : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                            }`}
                          >
                            {kbps} kbps
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between rounded-xl border border-[#292938] bg-[#0d0d14] px-3 py-2">
                    <div>
                      <span className="block text-xs font-medium text-[#F8F8FC]">
                        Lock Original Frame Rate ({meta?.fps ?? 30} fps)
                      </span>
                      <span className="block text-[10px] text-[#9999AA]">
                        Never drops or alters source frame timing.
                      </span>
                    </div>
                    <Switch checked={preserveSourceFps} onCheckedChange={setPreserveSourceFps} />
                  </div>
                </div>
              }
            />

            {isCompressing && progress && (
              <Card>
                <CardContent className="p-4 space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-[#F8F8FC]">{progress.stageLabel}</span>
                    <span className="font-mono text-[#C3CAFF]">{Math.round(progress.progress * 100)}%</span>
                  </div>
                  <Progress value={Math.round(progress.progress * 100)} />
                </CardContent>
              </Card>
            )}

            {errorMsg && (
              <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">
                {errorMsg}
              </div>
            )}

            {meta && (
              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  size="lg"
                  className="flex-1"
                  disabled={isCompressing}
                  onClick={() => void handleCompress()}
                >
                  {isCompressing ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Minimize2 className="h-4 w-4" />
                  )}
                  {isCompressing ? 'Compressing Video...' : 'Compress Video'}
                </Button>

                {isCompressing && (
                  <Button type="button" size="lg" variant="outline" onClick={() => cancelRef.current?.()}>
                    Cancel
                  </Button>
                )}

                {result && (
                  <Button
                    type="button"
                    size="lg"
                    variant="secondary"
                    onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                  >
                    <Download className="h-4 w-4 text-emerald-400" />
                    Download ({formatBytes(result.outputSizeBytes)})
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
