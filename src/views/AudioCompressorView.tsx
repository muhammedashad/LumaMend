import * as React from 'react';
import { CheckCircle2, Download, FileAudio, Info, Loader2, Minimize2, RotateCcw } from 'lucide-react';
import { getSupportedTargetFormats } from '@/engine/formatMatrix';
import {
  compressAudioWithTarget,
  inspectAudioSource,
  type AudioExportFormat,
  type AudioSourceInspection,
  type ProcessedAudioResult,
} from '@/engine/audioStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function AudioCompressorView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [info, setInfo] = React.useState<AudioSourceInspection | null>(null);
  const [targetFormat, setTargetFormat] = React.useState<AudioExportFormat>('mp3');
  const [mode, setMode] = React.useState<'bitrate' | 'target-size'>('bitrate');
  const [bitrateKbps, setBitrateKbps] = React.useState<48 | 64 | 96 | 128 | 192>(96);
  const [targetSizeKb, setTargetSizeKb] = React.useState(500);
  const [channels, setChannels] = React.useState<'original' | '1' | '2'>('original');
  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [result, setResult] = React.useState<
    (ProcessedAudioResult & { targetAchieved: boolean; appliedBitrateKbps: number }) | null
  >(null);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [audioSupport, setAudioSupport] = React.useState<Record<string, boolean>>({});

  React.useEffect(() => {
    void getSupportedTargetFormats().then((map) => {
      const rec: Record<string, boolean> = {};
      for (const opt of map.audio) {
        rec[opt.id.replace('audio-', '')] = opt.supported;
      }
      setAudioSupport(rec);
    });
  }, []);

  const handleReset = () => {
    if (result?.url) URL.revokeObjectURL(result.url);
    setFile(null);
    setInfo(null);
    setResult(null);
    setErrorMsg(null);
    setProgressPct(0);
    setProgressMsg('');
  };

  React.useEffect(() => {
    return () => {
      if (result?.url) URL.revokeObjectURL(result.url);
    };
  }, [result?.url]);

  const handleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    setFile(f);
    try {
      const meta = await inspectAudioSource(f);
      setInfo(meta);
      setTargetSizeKb(Math.max(32, Math.round((f.size / 1024) * 0.45)));
    } catch (err) {
      setInfo(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read audio file.');
    }
  };

  const handleCompress = async () => {
    if (!file || !info || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    try {
      const res = await compressAudioWithTarget(
        file,
        info,
        {
          targetFormat,
          mode,
          bitrateKbps,
          channels: channels === 'original' ? null : (Number(channels) as 1 | 2),
          targetSizeKb,
        },
        {
          onProgress: (p, l) => {
            setProgressPct(p);
            setProgressMsg(l);
          },
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Audio compression failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const reductionPct = result
    ? (((result.originalSizeBytes - result.outputSizeBytes) / Math.max(1, result.originalSizeBytes)) * 100).toFixed(1)
    : null;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">Audio Compressor</h1>
          <p className="text-sm text-[#9999AA]">
            Reduce MP3, WAV, M4A, OGG, and FLAC sizes locally with bitrate presets, mono downmixing, and KB target size search.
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
            onClick={handleCompress}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Minimize2 className="h-4 w-4" />}
            Compress Audio
          </Button>
        </div>
      </div>

      <Dropzone
        accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac,.aac"
        multiple={false}
        compact={Boolean(file)}
        title="Drop an audio file to reduce its file size locally"
        subtitle="Calculates exact before and after file sizes without destructive distortion."
        formatsLabel="WAV · MP3 · M4A · AAC · OGG · FLAC"
        error={errorMsg}
        onFilesSelected={(files) => void handleFile(files)}
      />

      {info && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-7 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-base truncate">
                  <FileAudio className="h-4 w-4 text-emerald-400" />
                  {info.filename}
                </CardTitle>
                <CardDescription className="font-mono text-[11px]">
                  {info.audioCodec ?? info.sourceContainer} · {info.sampleRate} Hz · {info.channels}ch ·{' '}
                  {info.durationSeconds}s · {formatBytes(info.fileSizeBytes)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                {isBusy && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-[#9999AA]">
                      <span>{progressMsg}</span>
                      <span>{progressPct}%</span>
                    </div>
                    <Progress value={progressPct} />
                  </div>
                )}

                {result && (
                  <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2 font-semibold text-emerald-300">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4" />
                        Compressed at {result.appliedBitrateKbps} kbps
                      </span>
                      <Badge variant="success">
                        {Number(reductionPct) >= 0 ? `${reductionPct}% smaller` : 'Encoded'}
                      </Badge>
                    </div>
                    <p className="font-mono text-[#F8F8FC]">
                      Original: {formatBytes(result.originalSizeBytes)} → Output: {formatBytes(result.outputSizeBytes)}
                    </p>
                    {result.warnings.map((w, i) => (
                      <div key={i} className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">
                        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{w}</span>
                      </div>
                    ))}
                    <audio src={result.url} controls className="w-full" />
                    <Button
                      type="button"
                      className="min-h-[44px] w-full"
                      onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download {result.outputFilename}
                    </Button>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 lg:col-span-5 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Compression Options</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={mode === 'bitrate' ? 'secondary' : 'outline'}
                    onClick={() => setMode('bitrate')}
                  >
                    Bitrate Preset
                  </Button>
                  <Button
                    type="button"
                    variant={mode === 'target-size' ? 'secondary' : 'outline'}
                    onClick={() => setMode('target-size')}
                  >
                    Target KB Size
                  </Button>
                </div>

                {mode === 'bitrate' ? (
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Bitrate Preset</label>
                    <select
                      value={bitrateKbps}
                      onChange={(e) => setBitrateKbps(Number(e.target.value) as typeof bitrateKbps)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value={48}>48 kbps (Small Voice)</option>
                      <option value={64}>64 kbps (Voice / Podcast)</option>
                      <option value={96}>96 kbps (Balanced Small)</option>
                      <option value={128}>128 kbps (Balanced Music)</option>
                      <option value={192}>192 kbps (High Quality)</option>
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Target Size (KB)</label>
                    <input
                      type="number"
                      min={16}
                      max={102400}
                      value={targetSizeKb}
                      onChange={(e) => setTargetSizeKb(Math.max(16, Number(e.target.value) || 64))}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-xs text-[#F8F8FC]"
                    />
                  </div>
                )}

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Output Container</label>
                    <select
                      value={targetFormat}
                      onChange={(e) => setTargetFormat(e.target.value as AudioExportFormat)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value="mp3" disabled={audioSupport.mp3 === false}>
                        MP3 {audioSupport.mp3 === false ? '(Unsupported)' : ''}
                      </option>
                      <option value="ogg" disabled={audioSupport.ogg === false}>
                        OGG (Opus — Ultra compact) {audioSupport.ogg === false ? '(Unsupported)' : ''}
                      </option>
                      <option value="m4a" disabled={audioSupport.m4a === false}>
                        M4A (AAC) {audioSupport.m4a === false ? '(Unsupported)' : ''}
                      </option>
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Channels</label>
                    <select
                      value={channels}
                      onChange={(e) => setChannels(e.target.value as typeof channels)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value="original">Original ({info.channels}ch)</option>
                      <option value="1">Mono (Smaller voice)</option>
                      <option value="2">Stereo (2ch)</option>
                    </select>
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
