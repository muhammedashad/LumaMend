import * as React from 'react';
import {
  Camera,
  CheckCircle2,
  Download,
  FlipHorizontal2,
  Gauge,
  Images,
  Loader2,
  RotateCcw,
  RotateCw,
  Scissors,
  VolumeX,
} from 'lucide-react';
import {
  extractVideoFramesOrSequence,
  inspectVideoStudioSource,
  runVideoConvertOrTransform,
  type VideoContainerTarget,
  type VideoStudioExportResult,
  type VideoStudioInspection,
} from '@/engine/videoStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function VideoCutterView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [inspection, setInspection] = React.useState<VideoStudioInspection | null>(null);
  const [tab, setTab] = React.useState<'cut-transform' | 'frames' | 'metadata'>('cut-transform');

  const [startSec, setStartSec] = React.useState(0);
  const [endSec, setEndSec] = React.useState(0);
  const [rotateDeg, setRotateDeg] = React.useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = React.useState(false);
  const [speedFactor, setSpeedFactor] = React.useState(1);
  const [muteAudio, setMuteAudio] = React.useState(false);
  const [targetContainer, setTargetContainer] = React.useState<Exclude<VideoContainerTarget, 'video-gif'>>('mp4-h264');

  // Frame extractor options
  const [thumbTime, setThumbTime] = React.useState(0);
  const [seqInterval, setSeqInterval] = React.useState(0.5);
  const [frameImageFmt, setFrameImageFmt] = React.useState<'image/png' | 'image/jpeg' | 'image/webp'>('image/png');
  const [frameExportResult, setFrameExportResult] = React.useState<{
    blob: Blob;
    url: string;
    filename: string;
    bytes: number;
    frameCount: number;
  } | null>(null);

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
    if (inspection?.previewUrl) URL.revokeObjectURL(inspection.previewUrl);
    if (result?.url) URL.revokeObjectURL(result.url);
    if (frameExportResult?.url) URL.revokeObjectURL(frameExportResult.url);
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    setSourceUrl(null);
    setFile(null);
    setInspection(null);
    setResult(null);
    setFrameExportResult(null);
    setErrorMsg(null);
    setProgressPct(0);
    setProgressLabel('');
  };

  React.useEffect(() => {
    return () => {
      if (inspection?.previewUrl) URL.revokeObjectURL(inspection.previewUrl);
      if (result?.url) URL.revokeObjectURL(result.url);
      if (frameExportResult?.url) URL.revokeObjectURL(frameExportResult.url);
    };
  }, [inspection?.previewUrl, result?.url, frameExportResult?.url]);

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    if (inspection?.previewUrl) URL.revokeObjectURL(inspection.previewUrl);
    if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    setResult(null);
    setSourceUrl(URL.createObjectURL(f));
    setFile(f);
    try {
      const info = await inspectVideoStudioSource(f);
      setInspection(info);
      setStartSec(0);
      setEndSec(info.durationSeconds);
      setThumbTime(Number(Math.min(info.durationSeconds, info.durationSeconds * 0.25).toFixed(2)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read video metadata.');
    }
  };

  const handleExportClip = async () => {
    if (!file || !inspection || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressLabel('Trimming & transforming video...');
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const res = await runVideoConvertOrTransform(
        file,
        {
          targetFormat: targetContainer,
          qualityTier: 'high',
          trimStartSec: startSec,
          trimEndSec: endSec,
          rotateDeg,
          flipH,
          speedFactor,
          audioMode: muteAudio ? 'mute' : 'preserve',
          allowDirectStreamCopy: rotateDeg === 0 && !flipH && speedFactor === 1 && !muteAudio,
        },
        {
          onProgress: (p, l) => {
            setProgressPct(p);
            setProgressLabel(l);
          },
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Video trim/transform failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleExtractFrames = async (mode: 'single-thumbnail' | 'sequence-zip') => {
    if (!file || !inspection || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    if (frameExportResult?.url) URL.revokeObjectURL(frameExportResult.url);
    setFrameExportResult(null);

    try {
      const out = await extractVideoFramesOrSequence(
        file,
        {
          mode,
          timestampSec: thumbTime,
          startSec,
          endSec,
          intervalSec: seqInterval,
          imageFormat: frameImageFmt,
        },
        (p, l) => {
          setProgressPct(p);
          setProgressLabel(l);
        }
      );
      setFrameExportResult({
        blob: out.blob,
        url: out.url,
        filename: out.filename,
        bytes: out.blob.size,
        frameCount: out.frameCount,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Frame extraction failed.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            Video Cutter, Speed, Rotate &amp; Frame Extractor
          </h1>
          <p className="text-sm text-[#9999AA]">
            Trim timelines, rotate or flip orientation, change playback speed with audio sync, extract thumbnails, or export image sequences.
          </p>
        </div>
        {file && !isBusy && (
          <Button type="button" variant="outline" onClick={handleReset} className="min-h-[44px]">
            <RotateCcw className="h-4 w-4" />
            Reset
          </Button>
        )}
      </div>

      <Dropzone
        accept="video/*,.mp4,.mov,.webm,.mkv,.m4v"
        multiple={false}
        compact={Boolean(file)}
        modeIcon="video"
        title="Drop a video to trim, rotate, change speed, or extract frames"
        subtitle="Frame-accurate trimming and lossless metadata inspection inside your browser."
        formatsLabel="MP4 · MOV · WEBM · MKV"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {inspection && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base truncate">{inspection.filename}</CardTitle>
                <CardDescription className="font-mono text-[11px]">
                  {inspection.width}×{inspection.height} · {inspection.fps} fps · {inspection.durationSeconds}s ·{' '}
                  {inspection.videoCodec}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="overflow-hidden rounded-xl border border-[#292938] bg-black">
                  <video
                    src={result ? result.url : sourceUrl ?? undefined}
                    controls
                    className="max-h-[420px] w-full"
                  />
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
                        {result.outputFilename}
                      </p>
                      <p className="font-mono text-[#9999AA]">
                        {result.outputWidth}×{result.outputHeight} · {result.outputDurationSeconds}s ·{' '}
                        {formatBytes(result.outputSizeBytes)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      className="min-h-[44px]"
                      onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download Video
                    </Button>
                  </div>
                )}

                {frameExportResult && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#8B5CF6]/40 bg-[#8B5CF6]/10 p-3 text-xs">
                    <div>
                      <p className="font-semibold text-[#F8F8FC]">
                        Extracted {frameExportResult.frameCount} {frameExportResult.frameCount > 1 ? 'frames (ZIP)' : 'thumbnail'}
                      </p>
                      <p className="font-mono text-[#9999AA]">
                        {frameExportResult.filename} · {formatBytes(frameExportResult.bytes)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      className="min-h-[44px]"
                      onClick={() =>
                        triggerValidatedDownload(frameExportResult.blob, frameExportResult.filename)
                      }
                    >
                      <Download className="h-4 w-4" />
                      Download
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
              <TabsList className="grid w-full grid-cols-3">
                <TabsTrigger value="cut-transform">Cut &amp; Speed</TabsTrigger>
                <TabsTrigger value="frames">Frames / Thumb</TabsTrigger>
                <TabsTrigger value="metadata">Metadata</TabsTrigger>
              </TabsList>

              <TabsContent value="cut-transform" className="space-y-4 pt-3">
                <Card>
                  <CardContent className="space-y-4 p-4 text-xs">
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">Trim Start (sec)</label>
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
                        <label className="block text-[11px] text-[#9999AA]">Trim End (sec)</label>
                        <input
                          type="number"
                          min={startSec + 0.1}
                          max={inspection.durationSeconds}
                          step={0.1}
                          value={endSec}
                          onChange={(e) =>
                            setEndSec(
                              Math.min(inspection.durationSeconds, Math.max(startSec + 0.1, Number(e.target.value) || 0))
                            )
                          }
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                        />
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="flex items-center gap-1.5 text-[11px] text-[#9999AA]">
                        <Gauge className="h-3.5 w-3.5 text-[#8B5CF6]" />
                        Playback Speed ({speedFactor}×)
                      </label>
                      <div className="grid grid-cols-5 gap-1.5">
                        {[0.5, 1, 1.5, 2, 3].map((spd) => (
                          <Button
                            key={spd}
                            type="button"
                            size="sm"
                            variant={speedFactor === spd ? 'secondary' : 'outline'}
                            onClick={() => setSpeedFactor(spd)}
                          >
                            {spd}×
                          </Button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => setRotateDeg((d) => (((d + 90) % 360) as 0 | 90 | 180 | 270))}
                        className="min-h-[44px]"
                      >
                        <RotateCw className="h-3.5 w-3.5" />
                        Rotate ({rotateDeg}°)
                      </Button>
                      <Button
                        type="button"
                        variant={flipH ? 'secondary' : 'outline'}
                        onClick={() => setFlipH((v) => !v)}
                        className="min-h-[44px]"
                      >
                        <FlipHorizontal2 className="h-3.5 w-3.5" />
                        Flip H
                      </Button>
                    </div>

                    <label className="flex min-h-[44px] items-center justify-between rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 cursor-pointer">
                      <span className="flex items-center gap-2">
                        <VolumeX className="h-3.5 w-3.5 text-[#9999AA]" />
                        Mute Output Audio
                      </span>
                      <input
                        type="checkbox"
                        checked={muteAudio}
                        onChange={(e) => setMuteAudio(e.target.checked)}
                        className="h-4 w-4 accent-[#8B5CF6]"
                      />
                    </label>

                    <div className="space-y-1">
                      <label className="block text-[11px] text-[#9999AA]">Output Container</label>
                      <select
                        value={targetContainer}
                        onChange={(e) => setTargetContainer(e.target.value as typeof targetContainer)}
                        className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                      >
                        <option value="mp4-h264">MP4 (H.264 / AAC)</option>
                        <option value="webm-vp9">WebM (VP9 / Opus)</option>
                        <option value="mov-h264">MOV (H.264 / AAC)</option>
                      </select>
                    </div>

                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={handleExportClip}
                      className="min-h-[44px] w-full"
                    >
                      {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scissors className="h-4 w-4" />}
                      Export Trimmed / Edited Clip
                    </Button>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="frames" className="space-y-4 pt-3">
                <Card>
                  <CardContent className="space-y-4 p-4 text-xs">
                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">Thumbnail Timestamp (s)</label>
                        <input
                          type="number"
                          min={0}
                          max={inspection.durationSeconds}
                          step={0.1}
                          value={thumbTime}
                          onChange={(e) => setThumbTime(Number(e.target.value) || 0)}
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">Image Format</label>
                        <select
                          value={frameImageFmt}
                          onChange={(e) => setFrameImageFmt(e.target.value as typeof frameImageFmt)}
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                        >
                          <option value="image/png">PNG (Lossless)</option>
                          <option value="image/webp">WebP</option>
                          <option value="image/jpeg">JPEG</option>
                        </select>
                      </div>
                    </div>

                    <Button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleExtractFrames('single-thumbnail')}
                      className="min-h-[44px] w-full"
                    >
                      <Camera className="h-4 w-4" />
                      Extract Single Thumbnail Frame
                    </Button>

                    <div className="border-t border-[#292938] pt-3 space-y-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">
                          Sequence Interval (sec between frames inside Trim Range)
                        </label>
                        <input
                          type="number"
                          min={0.1}
                          max={30}
                          step={0.1}
                          value={seqInterval}
                          onChange={(e) => setSeqInterval(Math.max(0.1, Number(e.target.value) || 0.5))}
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-sm text-[#F8F8FC]"
                        />
                      </div>
                      <Button
                        type="button"
                        variant="secondary"
                        disabled={isBusy}
                        onClick={() => void handleExtractFrames('sequence-zip')}
                        className="min-h-[44px] w-full"
                      >
                        <Images className="h-4 w-4 text-[#8B5CF6]" />
                        Extract Video Image Sequence (ZIP)
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="metadata" className="space-y-4 pt-3">
                <Card>
                  <CardContent className="space-y-2 p-4 text-xs">
                    {[
                      ['Container', inspection.containerName],
                      ['Resolution', `${inspection.width} × ${inspection.height}`],
                      ['Frame Rate', `${inspection.fps} fps`],
                      ['Duration', `${inspection.durationSeconds} s`],
                      ['Video Codec', inspection.videoCodec ?? 'Unknown'],
                      ['Color Space', inspection.colorSpaceLabel],
                      ['Audio Stream', inspection.hasAudio ? `${inspection.audioCodec} · ${inspection.audioChannels}ch · ${inspection.audioSampleRate} Hz` : 'None'],
                      ...Object.entries(inspection.tags).map(([k, v]) => [`Tag: ${k}`, v]),
                    ].map(([k, v]) => (
                      <div
                        key={k}
                        className="flex items-center justify-between gap-2 rounded-lg border border-[#292938] bg-[#0e0e15] px-3 py-2"
                      >
                        <span className="text-[#9999AA]">{k}</span>
                        <span className="font-mono text-[#F8F8FC]">{v}</span>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </div>
        </div>
      )}
    </div>
  );
}
