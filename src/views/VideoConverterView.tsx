import * as React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileVideo,
  Info,
  Loader2,
  Play,
  VolumeX,
} from 'lucide-react';
import { inspectMediaIdentity, type DetectedFileIdentity } from '@/engine/formatMatrix';
import {
  detectHardwareCapabilities,
  type HardwareCapabilityProfile,
} from '@/engine/capabilities';
import {
  inspectVideoStudioSource,
  runVideoConvertOrTransform,
  type VideoContainerTarget,
  type VideoStudioExportResult,
  type VideoStudioInspection,
} from '@/engine/videoStudioEngine';
import type { ExportQualityTier } from '@/engine/imageCodec';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function VideoConverterView() {
  const [caps, setCaps] = React.useState<HardwareCapabilityProfile | null>(null);
  const [file, setFile] = React.useState<File | null>(null);
  const [identity, setIdentity] = React.useState<DetectedFileIdentity | null>(null);
  const [inspection, setInspection] = React.useState<VideoStudioInspection | null>(null);
  const [targetFormat, setTargetFormat] = React.useState<VideoContainerTarget>('mp4-h264');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [resolutionMode, setResolutionMode] = React.useState<'original' | '1080p' | '720p' | '480p'>('original');
  const [fpsOverride, setFpsOverride] = React.useState<'original' | '24' | '30' | '60'>('original');
  const [muteAudio, setMuteAudio] = React.useState(false);
  const [allowDirectCopy, setAllowDirectCopy] = React.useState(true);
  const [isProcessing, setIsProcessing] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressLabel, setProgressLabel] = React.useState('');
  const [result, setResult] = React.useState<VideoStudioExportResult | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const cancelRef = React.useRef<(() => void) | null>(null);

  React.useEffect(() => {
    void detectHardwareCapabilities().then(setCaps);
  }, []);

  React.useEffect(() => {
    return () => {
      if (inspection?.previewUrl) URL.revokeObjectURL(inspection.previewUrl);
      if (result?.url) URL.revokeObjectURL(result.url);
    };
  }, [inspection?.previewUrl, result?.url]);

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    if (inspection?.previewUrl) URL.revokeObjectURL(inspection.previewUrl);
    setResult(null);
    setInspection(null);
    setFile(f);

    const id = await inspectMediaIdentity(f);
    setIdentity(id);
    if (!id.canDecodeLocally) {
      setErrorMsg(id.unsupportedReason || `Cannot decode "${f.name}" in this browser.`);
      return;
    }
    try {
      const info = await inspectVideoStudioSource(f);
      setInspection(info);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to parse video container metadata.');
    }
  };

  const resolveScaledHeight = (w: number, h: number, maxH: number): { width: number; height: number } => {
    const scale = maxH / Math.max(w, h);
    if (scale >= 1) return { width: w, height: h };
    return {
      width: Math.max(2, Math.round((w * scale) / 2) * 2),
      height: Math.max(2, Math.round((h * scale) / 2) * 2),
    };
  };

  const handleConvert = async () => {
    if (!file || !inspection || isProcessing) return;
    setIsProcessing(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressLabel('Initializing video conversion pipeline...');
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const scaled =
        resolutionMode === 'original'
          ? { width: undefined, height: undefined }
          : resolveScaledHeight(
              inspection.width,
              inspection.height,
              resolutionMode === '1080p' ? 1080 : resolutionMode === '720p' ? 720 : 480
            );

      const res = await runVideoConvertOrTransform(
        file,
        {
          targetFormat,
          qualityTier,
          width: scaled.width,
          height: scaled.height,
          fps: fpsOverride === 'original' ? undefined : Number(fpsOverride),
          audioMode: muteAudio ? 'mute' : 'preserve',
          allowDirectStreamCopy: allowDirectCopy,
        },
        {
          onProgress: (p, l) => {
            setProgressPct(p);
            setProgressLabel(l);
          },
          onCancelReady: (fn) => {
            cancelRef.current = fn;
          },
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Video conversion failed.');
    } finally {
      setIsProcessing(false);
      cancelRef.current = null;
    }
  };

  const targetChoices: Array<{ id: VideoContainerTarget; label: string; enabled: boolean }> = [
    { id: 'mp4-h264', label: 'MP4 (H.264 / AAC)', enabled: caps?.videoCodecs.h264.supported ?? true },
    { id: 'webm-vp9', label: 'WebM (VP9 / Opus)', enabled: caps?.videoCodecs.vp9.supported ?? true },
    { id: 'mov-h264', label: 'MOV (QuickTime)', enabled: caps?.videoCodecs.h264.supported ?? true },
    { id: 'mkv-vp9', label: 'MKV (Matroska)', enabled: caps?.videoCodecs.vp9.supported ?? true },
    { id: 'mp4-av1', label: 'MP4 (AV1)', enabled: caps?.videoCodecs.av1.supported ?? false },
    { id: 'mp4-h265', label: 'MP4 (H.265 HEVC)', enabled: caps?.videoCodecs.h265.supported ?? false },
    { id: 'video-gif', label: 'Animated GIF', enabled: true },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">Video Converter</h1>
          <p className="text-sm text-[#9999AA]">
            Convert between MP4, MOV, WebM, MKV, and Animated GIF locally with direct stream copy when compatible.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isProcessing && (
            <Button type="button" variant="outline" onClick={() => cancelRef.current?.()} className="min-h-[44px]">
              Cancel
            </Button>
          )}
          <Button
            type="button"
            disabled={!inspection || isProcessing}
            onClick={handleConvert}
            className="min-h-[44px]"
          >
            {isProcessing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Convert Video
          </Button>
        </div>
      </div>

      <Dropzone
        accept="video/*,.mp4,.mov,.webm,.mkv,.m4v,.ts"
        multiple={false}
        compact={Boolean(file)}
        modeIcon="video"
        title="Drop a video file to convert containers or codecs"
        subtitle="Preserves original resolution, FPS, and audio track by default via WebCodecs & Mediabunny."
        formatsLabel="MP4 · MOV · WEBM · MKV · M4V · MPEG-TS"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {identity && !identity.canDecodeLocally && identity.suggestedAlternatives.length > 0 && (
        <div className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-medium">Compatible workaround:</p>
            <p>{identity.suggestedAlternatives.join(' · ')}</p>
          </div>
        </div>
      )}

      {inspection && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base truncate">{inspection.filename}</CardTitle>
                    <CardDescription className="font-mono text-[11px]">
                      {inspection.containerName} · {inspection.width}×{inspection.height} · {inspection.fps} fps ·{' '}
                      {inspection.durationSeconds}s · {formatBytes(inspection.fileSizeBytes)}
                    </CardDescription>
                  </div>
                  <Badge variant={inspection.hasAudio ? 'success' : 'secondary'}>
                    {inspection.hasAudio ? `Audio: ${inspection.audioCodec ?? 'Yes'}` : 'Silent Video'}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="overflow-hidden rounded-xl border border-[#292938] bg-[#0a0a0f]">
                  {result ? (
                    result.formatLabel === 'Animated GIF' ? (
                      <img src={result.url} alt={result.outputFilename} className="max-h-[420px] w-full object-contain" />
                    ) : (
                      <video src={result.url} controls className="max-h-[420px] w-full bg-black" />
                    )
                  ) : inspection.previewUrl ? (
                    <img src={inspection.previewUrl} alt={inspection.filename} className="max-h-[420px] w-full object-contain" />
                  ) : null}
                </div>

                {isProcessing && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-xs text-[#9999AA]">
                      <span>{progressLabel}</span>
                      <span>{progressPct}%</span>
                    </div>
                    <Progress value={progressPct} />
                  </div>
                )}

                {result && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs">
                    <div className="space-y-0.5">
                      <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                        <CheckCircle2 className="h-4 w-4" />
                        {result.formatLabel} Ready
                        {result.didDirectStreamCopy && (
                          <Badge variant="blue" className="text-[10px]">
                            Direct Stream Copy
                          </Badge>
                        )}
                      </p>
                      <p className="font-mono text-[#9999AA]">
                        {result.outputWidth}×{result.outputHeight} · {result.outputFps} fps · {result.outputCodecLabel} ·{' '}
                        {formatBytes(result.outputSizeBytes)} · {result.processingTimeMs} ms
                      </p>
                    </div>
                    <Button
                      type="button"
                      className="min-h-[44px]"
                      onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download ({formatBytes(result.outputSizeBytes)})
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileVideo className="h-4 w-4 text-[#6D7CFF]" />
                  Target Container &amp; Codecs
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {targetChoices.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      disabled={!c.enabled}
                      onClick={() => setTargetFormat(c.id)}
                      className={`min-h-[44px] rounded-xl border px-3 py-2 text-left font-medium transition-colors ${
                        !c.enabled
                          ? 'border-[#292938]/50 bg-[#0b0b10] text-[#9999AA]/40 cursor-not-allowed'
                          : targetFormat === c.id
                            ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC] cursor-pointer'
                            : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC] cursor-pointer'
                      }`}
                    >
                      {c.label}
                      {!c.enabled && <span className="block text-[10px]">Unsupported in browser</span>}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Resolution</label>
                    <select
                      value={resolutionMode}
                      onChange={(e) => setResolutionMode(e.target.value as typeof resolutionMode)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value="original">Original ({inspection.width}×{inspection.height})</option>
                      <option value="1080p">Max 1080p</option>
                      <option value="720p">Max 720p</option>
                      <option value="480p">Max 480p</option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Frame Rate</label>
                    <select
                      value={fpsOverride}
                      onChange={(e) => setFpsOverride(e.target.value as typeof fpsOverride)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value="original">Original ({inspection.fps} fps)</option>
                      <option value="24">24 fps</option>
                      <option value="30">30 fps</option>
                      <option value="60">60 fps</option>
                    </select>
                  </div>
                </div>

                <div className="space-y-1">
                  <label className="block text-[11px] text-[#9999AA]">Quality Tier</label>
                  <select
                    value={qualityTier}
                    onChange={(e) => setQualityTier(e.target.value as ExportQualityTier)}
                    className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                  >
                    <option value="maximum">Maximum Quality</option>
                    <option value="high">High Quality (Default)</option>
                    <option value="balanced">Balanced</option>
                    <option value="small-file">Small File</option>
                  </select>
                </div>

                <label className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 cursor-pointer">
                  <span>Direct Stream Copy when compatible</span>
                  <input
                    type="checkbox"
                    checked={allowDirectCopy}
                    onChange={(e) => setAllowDirectCopy(e.target.checked)}
                    className="h-4 w-4 accent-[#8B5CF6]"
                  />
                </label>

                <label className="flex min-h-[44px] items-center justify-between gap-2 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 cursor-pointer">
                  <span className="flex items-center gap-2">
                    <VolumeX className="h-3.5 w-3.5 text-[#9999AA]" />
                    Mute Audio Track
                  </span>
                  <input
                    type="checkbox"
                    checked={muteAudio}
                    onChange={(e) => setMuteAudio(e.target.checked)}
                    className="h-4 w-4 accent-[#8B5CF6]"
                  />
                </label>

                <div className="flex items-start gap-2 rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-[11px] text-[#9999AA]">
                  <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6D7CFF]" />
                  <span>
                    H.265 (HEVC) is only enabled when browser WebCodecs hardware licensing passes validation. Legacy AVI/3GP files require MP4/WebM pre-conversion.
                  </span>
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
