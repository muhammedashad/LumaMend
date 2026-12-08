import * as React from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FileVideo,
  Layers,
  Loader2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  inspectVideoStudioSource,
  runVideoMerge,
  type VideoContainerTarget,
  type VideoStudioExportResult,
  type VideoStudioInspection,
} from '@/engine/videoStudioEngine';
import type { ExportQualityTier } from '@/engine/imageCodec';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

interface MergeClipEntry {
  id: string;
  file: File;
  info: VideoStudioInspection;
}

export function VideoMergerView() {
  const [clips, setClips] = React.useState<MergeClipEntry[]>([]);
  const [targetFormat, setTargetFormat] = React.useState<Exclude<VideoContainerTarget, 'video-gif'>>('mp4-h264');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressLabel, setProgressLabel] = React.useState('');
  const [result, setResult] = React.useState<VideoStudioExportResult | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const clipsRef = React.useRef(clips);
  React.useEffect(() => {
    clipsRef.current = clips;
  }, [clips]);
  React.useEffect(() => {
    return () => {
      for (const c of clipsRef.current) {
        if (c.info.previewUrl) URL.revokeObjectURL(c.info.previewUrl);
      }
      if (result?.url) URL.revokeObjectURL(result.url);
    };
  }, [result?.url]);

  const handleFiles = async (files: File[]) => {
    setErrorMsg(null);
    const added: MergeClipEntry[] = [];
    for (const f of files) {
      try {
        const info = await inspectVideoStudioSource(f);
        added.push({
          id: `${f.name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          file: f,
          info,
        });
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : `Failed to inspect ${f.name}`);
      }
    }
    if (added.length > 0) setClips((prev) => [...prev, ...added]);
  };

  const moveClip = (idx: number, dir: -1 | 1) => {
    setClips((prev) => {
      const next = [...prev];
      const swap = idx + dir;
      if (swap < 0 || swap >= next.length) return prev;
      [next[idx], next[swap]] = [next[swap], next[idx]];
      return next;
    });
  };

  const handleMerge = async () => {
    if (clips.length < 2 || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressLabel('Starting clip timeline merger...');
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const res = await runVideoMerge(
        clips.map((c) => c.file),
        { targetFormat, qualityTier },
        {
          onProgress: (p, l) => {
            setProgressPct(p);
            setProgressLabel(l);
          },
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Video merge failed.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">Video Merger</h1>
          <p className="text-sm text-[#9999AA]">
            Join multiple video clips sequentially with unified resolution, monotonic timestamps, and synchronized audio.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {clips.length > 0 && !isBusy && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                for (const c of clips) {
                  if (c.info.previewUrl) URL.revokeObjectURL(c.info.previewUrl);
                }
                if (result?.url) URL.revokeObjectURL(result.url);
                setClips([]);
                setResult(null);
                setErrorMsg(null);
                setProgressPct(0);
                setProgressLabel('');
              }}
              className="min-h-[44px]"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          )}
          <Button
            type="button"
            disabled={clips.length < 2 || isBusy}
            onClick={handleMerge}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
            Merge {clips.length} Clips
          </Button>
        </div>
      </div>

      <Dropzone
        accept="video/*,.mp4,.mov,.webm,.mkv"
        multiple
        compact={clips.length > 0}
        modeIcon="video"
        title="Drop 2 or more video clips to join"
        subtitle="Clips are scaled with aspect preservation to match the first clip's canvas."
        formatsLabel="MP4 · MOV · WEBM · MKV"
        error={errorMsg}
        onFilesSelected={(files) => void handleFiles(files)}
      />

      {clips.length > 0 && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-2 lg:order-1 lg:col-span-7 space-y-3 min-w-0">
            {clips.map((clip, i) => (
              <Card key={clip.id}>
                <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3.5">
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#292938] bg-[#191924] font-mono text-xs text-[#8B5CF6]">
                      {i + 1}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#F8F8FC]">{clip.file.name}</p>
                      <p className="font-mono text-[11px] text-[#9999AA]">
                        {clip.info.width}×{clip.info.height} · {clip.info.durationSeconds}s · {formatBytes(clip.file.size)}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={i === 0}
                      onClick={() => moveClip(i, -1)}
                    >
                      <ArrowUp className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      disabled={i === clips.length - 1}
                      onClick={() => moveClip(i, 1)}
                    >
                      <ArrowDown className="h-4 w-4" />
                    </Button>
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        if (clip.info.previewUrl) URL.revokeObjectURL(clip.info.previewUrl);
                        setClips((prev) => prev.filter((x) => x.id !== clip.id));
                      }}
                    >
                      <Trash2 className="h-4 w-4 text-rose-300" />
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}

            {isBusy && (
              <div className="space-y-1.5 rounded-xl border border-[#292938] bg-[#12121A] p-4">
                <div className="flex justify-between font-mono text-xs text-[#9999AA]">
                  <span>{progressLabel}</span>
                  <span>{progressPct}%</span>
                </div>
                <Progress value={progressPct} />
              </div>
            )}
          </div>

          <div className="order-1 lg:order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base">
                  <FileVideo className="h-4 w-4 text-[#6D7CFF]" />
                  Merge Output Settings
                </CardTitle>
                <CardDescription>
                  Combined duration: {clips.reduce((s, c) => s + c.info.durationSeconds, 0).toFixed(2)}s
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#9999AA]">Container &amp; Codec</label>
                  <select
                    value={targetFormat}
                    onChange={(e) => setTargetFormat(e.target.value as typeof targetFormat)}
                    className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                  >
                    <option value="mp4-h264">MP4 (H.264 / AAC)</option>
                    <option value="webm-vp9">WebM (VP9 / Opus)</option>
                    <option value="mov-h264">MOV (H.264 / AAC)</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="block text-[11px] text-[#9999AA]">Quality Preset</label>
                  <select
                    value={qualityTier}
                    onChange={(e) => setQualityTier(e.target.value as ExportQualityTier)}
                    className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                  >
                    <option value="maximum">Maximum Quality</option>
                    <option value="high">High Quality</option>
                    <option value="balanced">Balanced</option>
                  </select>
                </div>
              </CardContent>
            </Card>

            {result && (
              <Card>
                <CardContent className="space-y-3 p-4">
                  <video src={result.url} controls className="max-h-[300px] w-full rounded-xl bg-black" />
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-semibold text-emerald-300">
                      <CheckCircle2 className="h-4 w-4" />
                      {result.outputWidth}×{result.outputHeight} · {result.outputDurationSeconds}s
                    </span>
                    <Button
                      type="button"
                      className="min-h-[44px] w-full sm:w-auto"
                      onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download Merged ({formatBytes(result.outputSizeBytes)})
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
