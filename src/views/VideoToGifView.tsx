import * as React from 'react';
import { CheckCircle2, Download, Film, Loader2, RotateCcw } from 'lucide-react';
import {
  inspectVideoStudioSource,
  runVideoToGif,
  type VideoStudioExportResult,
  type VideoStudioInspection,
} from '@/engine/videoStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function VideoToGifView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [info, setInfo] = React.useState<VideoStudioInspection | null>(null);
  const [startSec, setStartSec] = React.useState(0);
  const [endSec, setEndSec] = React.useState(6);
  const [fps, setFps] = React.useState(12);
  const [maxWidth, setMaxWidth] = React.useState(480);
  const [maxColors, setMaxColors] = React.useState(192);
  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressLabel, setProgressLabel] = React.useState('');
  const [result, setResult] = React.useState<VideoStudioExportResult | null>(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [sourceUrl, setSourceUrl] = React.useState<string | null>(null);

  React.useEffect(() => {
    return () => {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    };
  }, [sourceUrl]);

  const handleReset = () => {
    if (result?.url) URL.revokeObjectURL(result.url);
    if (info?.previewUrl) URL.revokeObjectURL(info.previewUrl);
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    setSourceUrl(null);
    setFile(null);
    setInfo(null);
    setResult(null);
    setErrorMsg(null);
    setProgressPct(0);
    setProgressLabel('');
  };

  React.useEffect(() => {
    return () => {
      if (info?.previewUrl) URL.revokeObjectURL(info.previewUrl);
      if (result?.url) URL.revokeObjectURL(result.url);
    };
  }, [info?.previewUrl, result?.url]);

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    if (info?.previewUrl) URL.revokeObjectURL(info.previewUrl);
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    setResult(null);
    setSourceUrl(URL.createObjectURL(f));
    setFile(f);
    try {
      const meta = await inspectVideoStudioSource(f);
      setInfo(meta);
      setStartSec(0);
      setEndSec(Math.min(meta.durationSeconds, 12));
      setMaxWidth(Math.min(meta.width, 480));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read video file.');
    }
  };

  const handleGenerateGif = async () => {
    if (!file || !info || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressLabel('Decoding frames for GIF...');
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const res = await runVideoToGif(
        file,
        { startSec, endSec, fps, maxWidth, maxColors },
        {
          onProgress: (p, l) => {
            setProgressPct(p);
            setProgressLabel(l);
          },
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'GIF export failed.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">Video to GIF Maker</h1>
          <p className="text-sm text-[#9999AA]">
            Create crisp palette-quantized animated GIFs locally with custom trim window, FPS, width, and color budget.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {file && !isBusy && (
            <Button type="button" variant="outline" onClick={handleReset} className="min-h-[44px]">
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          )}
          <Button
            type="button"
            disabled={!info || isBusy}
            onClick={handleGenerateGif}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Film className="h-4 w-4" />}
            Create Animated GIF
          </Button>
        </div>
      </div>

      <Dropzone
        accept="video/*,.mp4,.mov,.webm,.mkv"
        multiple={false}
        compact={Boolean(file)}
        modeIcon="video"
        title="Drop a video clip to convert to animated GIF"
        subtitle="Quantizes colors cleanly per frame in your browser without server uploads."
        formatsLabel="MP4 · MOV · WEBM · MKV → GIF"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {info && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base truncate">{info.filename}</CardTitle>
                <CardDescription className="font-mono text-[11px]">
                  {info.width}×{info.height} · {info.durationSeconds}s · {formatBytes(info.fileSizeBytes)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center justify-center overflow-hidden rounded-xl border border-[#292938] bg-[#0a0a0f] p-2">
                  {result ? (
                    <img src={result.url} alt={result.outputFilename} className="max-h-[400px] w-auto object-contain" />
                  ) : (
                    <video src={sourceUrl ?? undefined} controls className="max-h-[400px] w-full bg-black" />
                  )}
                </div>

                {isBusy && (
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
                    <div>
                      <p className="flex items-center gap-1.5 font-semibold text-emerald-300">
                        <CheckCircle2 className="h-4 w-4" />
                        {result.outputCodecLabel}
                      </p>
                      <p className="font-mono text-[#9999AA]">
                        {result.outputWidth}×{result.outputHeight} · {result.outputFps} fps · {formatBytes(result.outputSizeBytes)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      className="min-h-[44px]"
                      onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download GIF
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">GIF Settings</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Start (sec)</label>
                    <input
                      type="number"
                      min={0}
                      max={Math.max(0, endSec - 0.1)}
                      step={0.1}
                      value={startSec}
                      onChange={(e) => setStartSec(Math.max(0, Number(e.target.value) || 0))}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">End (sec)</label>
                    <input
                      type="number"
                      min={startSec + 0.1}
                      max={info.durationSeconds}
                      step={0.1}
                      value={endSec}
                      onChange={(e) => setEndSec(Math.min(info.durationSeconds, Number(e.target.value) || 0))}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#9999AA]">GIF Frame Rate</span>
                    <span className="font-mono text-[#F8F8FC]">{fps} fps</span>
                  </div>
                  <Slider value={[fps]} min={4} max={24} step={1} onValueChange={([v]) => setFps(v)} />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#9999AA]">Max Output Width (aspect-locked)</span>
                    <span className="font-mono text-[#F8F8FC]">{maxWidth} px</span>
                  </div>
                  <Slider
                    value={[maxWidth]}
                    min={160}
                    max={Math.min(1080, Math.max(240, info.width))}
                    step={20}
                    onValueChange={([v]) => setMaxWidth(v)}
                  />
                </div>

                <div className="space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-[#9999AA]">Palette Colors</span>
                    <span className="font-mono text-[#F8F8FC]">{maxColors}</span>
                  </div>
                  <Slider value={[maxColors]} min={32} max={256} step={16} onValueChange={([v]) => setMaxColors(v)} />
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
