import * as React from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Download,
  FileAudio,
  Layers,
  Loader2,
  Music,
  RotateCcw,
  Scissors,
  Trash2,
  Volume2,
} from 'lucide-react';
import { getSupportedTargetFormats } from '@/engine/formatMatrix';
import {
  extractOrConvertAudio,
  inspectAudioSource,
  mergeAudioTracks,
  normalizeAudioVolume,
  type AudioExportFormat,
  type AudioSourceInspection,
  type ProcessedAudioResult,
} from '@/engine/audioStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function AudioConverterView() {
  const [tab, setTab] = React.useState<'convert' | 'normalize' | 'merge'>('convert');

  // Convert / Trim single file
  const [file, setFile] = React.useState<File | null>(null);
  const [info, setInfo] = React.useState<AudioSourceInspection | null>(null);
  const [targetFormat, setTargetFormat] = React.useState<AudioExportFormat>('mp3');
  const [bitrateKbps, setBitrateKbps] = React.useState<96 | 128 | 192 | 256 | 320>(192);
  const [channels, setChannels] = React.useState<'original' | '1' | '2'>('original');
  const [trimStart, setTrimStart] = React.useState(0);
  const [trimEnd, setTrimEnd] = React.useState(0);
  const [peakTargetDb, setPeakTargetDb] = React.useState<-1 | -3 | -6>(-1);
  const [normStats, setNormStats] = React.useState<{ inputPeakDb: number; peakGainAppliedDb: number } | null>(null);

  // Merge multi-track
  const [mergeFiles, setMergeFiles] = React.useState<File[]>([]);

  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [result, setResult] = React.useState<ProcessedAudioResult | null>(null);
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
    setMergeFiles([]);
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

  const handleSingleFile = async (files: File[]) => {
    const f = files[0];
    if (!f) return;
    setErrorMsg(null);
    setNormStats(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    setFile(f);
    try {
      const meta = await inspectAudioSource(f);
      setInfo(meta);
      setTrimStart(0);
      setTrimEnd(meta.durationSeconds);
    } catch (err) {
      setInfo(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read audio stream.');
    }
  };

  const handleConvertTrim = async () => {
    if (!file || !info || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setNormStats(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const res = await extractOrConvertAudio(
        file,
        {
          targetFormat,
          bitrateKbps,
          trimStartSec: trimStart > 0.05 ? trimStart : undefined,
          trimEndSec: trimEnd < info.durationSeconds - 0.05 ? trimEnd : undefined,
          channels: channels === 'original' ? null : (Number(channels) as 1 | 2),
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
      setErrorMsg(err instanceof Error ? err.message : 'Audio conversion failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleNormalize = async () => {
    if (!file || !info || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    try {
      const res = await normalizeAudioVolume(
        file,
        { targetFormat, targetPeakDb: peakTargetDb, bitrateKbps: 192 },
        (p, l) => {
          setProgressPct(p);
          setProgressMsg(l);
        }
      );
      setNormStats({ inputPeakDb: res.inputPeakDb, peakGainAppliedDb: res.peakGainAppliedDb });
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Volume normalization failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleMerge = async () => {
    if (mergeFiles.length < 2 || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);
    try {
      const res = await mergeAudioTracks(
        mergeFiles,
        { targetFormat, bitrateKbps: 192 },
        (p, l) => {
          setProgressPct(p);
          setProgressMsg(l);
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Audio merge failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const moveMerge = (idx: number, dir: -1 | 1) => {
    setMergeFiles((prev) => {
      const next = [...prev];
      const sw = idx + dir;
      if (sw < 0 || sw >= next.length) return prev;
      [next[idx], next[sw]] = [next[sw], next[idx]];
      return next;
    });
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            Audio Converter, Trimmer, Normalizer &amp; Merger
          </h1>
          <p className="text-sm text-[#9999AA]">
            Convert across MP3, WAV, M4A (AAC), OGG (Opus), and FLAC, trim ranges, normalize loudness, merge tracks, and inspect audio tags locally.
          </p>
        </div>
        {(file || mergeFiles.length > 0) && !isBusy && (
          <Button type="button" variant="outline" onClick={handleReset} className="min-h-[44px]">
            <RotateCcw className="h-4 w-4" />
            Reset
          </Button>
        )}
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)}>
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="convert">
            <Scissors className="h-3.5 w-3.5 mr-1.5" />
            Convert &amp; Trim
          </TabsTrigger>
          <TabsTrigger value="normalize">
            <Volume2 className="h-3.5 w-3.5 mr-1.5" />
            Volume Normalizer
          </TabsTrigger>
          <TabsTrigger value="merge">
            <Layers className="h-3.5 w-3.5 mr-1.5" />
            Audio Merger
          </TabsTrigger>
        </TabsList>

        {(tab === 'convert' || tab === 'normalize') && (
          <div className="pt-4 space-y-4">
            <Dropzone
              accept="audio/*,video/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.weba,.mp4,.webm"
              multiple={false}
              compact={Boolean(file)}
              title="Drop an audio file (or video with audio) to process"
              subtitle="Decodes audio streams locally via Mediabunny without server upload."
              formatsLabel="MP3 · WAV · AAC · M4A · OGG · FLAC · WEBM"
              error={errorMsg}
              onFilesSelected={(files) => void handleSingleFile(files)}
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
                        {info.sourceContainer} · {info.audioCodec ?? 'Audio'} · {info.sampleRate} Hz ·{' '}
                        {info.channels}ch · {info.durationSeconds}s · {formatBytes(info.fileSizeBytes)}
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-3 text-xs">
                      {Object.values(info.tags).some(Boolean) && (
                        <div className="flex flex-wrap gap-1.5">
                          {info.tags.title && <Badge variant="secondary">Title: {info.tags.title}</Badge>}
                          {info.tags.artist && <Badge variant="secondary">Artist: {info.tags.artist}</Badge>}
                          {info.tags.album && <Badge variant="secondary">Album: {info.tags.album}</Badge>}
                        </div>
                      )}

                      {isBusy && (
                        <div className="space-y-1">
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
                              {result.formatLabel} · {result.durationSeconds}s
                            </span>
                            <span className="font-mono">
                              {formatBytes(result.originalSizeBytes)} → {formatBytes(result.outputSizeBytes)}
                            </span>
                          </div>
                          {normStats && (
                            <p className="font-mono text-[11px] text-[#D8C7FF]">
                              Source peak: {normStats.inputPeakDb} dBFS · Applied gain: {normStats.peakGainAppliedDb >= 0 ? '+' : ''}{normStats.peakGainAppliedDb} dB
                            </p>
                          )}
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
                      <CardTitle className="text-base">
                        {tab === 'normalize' ? 'Volume Normalization' : 'Format, Bitrate & Trim'}
                      </CardTitle>
                    </CardHeader>
                    <CardContent className="space-y-4 text-xs">
                      <div className="space-y-1">
                        <label className="block text-[11px] text-[#9999AA]">Target Format</label>
                        <select
                          value={targetFormat}
                          onChange={(e) => setTargetFormat(e.target.value as AudioExportFormat)}
                          className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                        >
                          <option value="mp3" disabled={audioSupport.mp3 === false}>
                            MP3 (LAME WASM) {audioSupport.mp3 === false ? '(Unsupported)' : ''}
                          </option>
                          <option value="wav" disabled={audioSupport.wav === false}>
                            WAV (Lossless PCM)
                          </option>
                          <option value="m4a" disabled={audioSupport.m4a === false}>
                            M4A (AAC) {audioSupport.m4a === false ? '(Unsupported)' : ''}
                          </option>
                          <option value="ogg" disabled={audioSupport.ogg === false}>
                            OGG (Opus) {audioSupport.ogg === false ? '(Unsupported)' : ''}
                          </option>
                          <option value="flac" disabled={audioSupport.flac !== true}>
                            FLAC {audioSupport.flac !== true ? '(Browser encoder unavailable)' : '(Lossless)'}
                          </option>
                        </select>
                      </div>

                      {tab === 'convert' ? (
                        <>
                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <label className="block text-[11px] text-[#9999AA]">Bitrate</label>
                              <select
                                value={bitrateKbps}
                                onChange={(e) => setBitrateKbps(Number(e.target.value) as typeof bitrateKbps)}
                                className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                              >
                                <option value={96}>96 kbps</option>
                                <option value={128}>128 kbps</option>
                                <option value={192}>192 kbps</option>
                                <option value={256}>256 kbps</option>
                                <option value={320}>320 kbps</option>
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
                                <option value="2">Stereo (2ch)</option>
                                <option value="1">Mono (1ch)</option>
                              </select>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-2">
                            <div className="space-y-1">
                              <label className="block text-[11px] text-[#9999AA]">Trim Start (s)</label>
                              <input
                                type="number"
                                min={0}
                                max={Math.max(0, trimEnd - 0.1)}
                                step={0.1}
                                value={trimStart}
                                onChange={(e) => setTrimStart(Math.max(0, Number(e.target.value) || 0))}
                                className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-xs text-[#F8F8FC]"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="block text-[11px] text-[#9999AA]">Trim End (s)</label>
                              <input
                                type="number"
                                min={trimStart + 0.1}
                                max={info.durationSeconds}
                                step={0.1}
                                value={trimEnd}
                                onChange={(e) =>
                                  setTrimEnd(Math.min(info.durationSeconds, Number(e.target.value) || 0))
                                }
                                className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-xs text-[#F8F8FC]"
                              />
                            </div>
                          </div>

                          <Button
                            type="button"
                            disabled={isBusy}
                            onClick={handleConvertTrim}
                            className="min-h-[44px] w-full"
                          >
                            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music className="h-4 w-4" />}
                            Convert / Trim Audio
                          </Button>
                        </>
                      ) : (
                        <>
                          <div className="space-y-1.5">
                            <label className="block text-[11px] text-[#9999AA]">Target Peak Ceiling</label>
                            <div className="grid grid-cols-3 gap-2">
                              {([-1, -3, -6] as const).map((db) => (
                                <Button
                                  key={db}
                                  type="button"
                                  size="sm"
                                  variant={peakTargetDb === db ? 'secondary' : 'outline'}
                                  onClick={() => setPeakTargetDb(db)}
                                >
                                  {db} dBFS
                                </Button>
                              ))}
                            </div>
                          </div>

                          <Button
                            type="button"
                            disabled={isBusy}
                            onClick={handleNormalize}
                            className="min-h-[44px] w-full"
                          >
                            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Volume2 className="h-4 w-4" />}
                            Normalize Peak Volume
                          </Button>
                        </>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </div>
            )}
          </div>
        )}

        <TabsContent value="merge" className="pt-4 space-y-4">
          <Dropzone
            accept="audio/*,.mp3,.wav,.m4a,.ogg,.flac"
            multiple
            compact={mergeFiles.length > 0}
            title="Drop 2 or more audio files to merge sequentially"
            subtitle="Resamples heterogeneous tracks safely into stereo PCM and exports unified audio."
            formatsLabel="MP3 · WAV · M4A · OGG · FLAC"
            error={errorMsg}
            onFilesSelected={(files) => setMergeFiles((prev) => [...prev, ...files])}
          />

          {mergeFiles.length > 0 && (
            <div className="space-y-3">
              {mergeFiles.map((mf, idx) => (
                <Card key={`${mf.name}-${idx}`}>
                  <CardContent className="flex flex-wrap items-center justify-between gap-2 p-3 text-xs">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-[#292938] bg-[#191924] font-mono text-[#8B5CF6]">
                        {idx + 1}
                      </span>
                      <span className="truncate font-medium text-[#F8F8FC]">{mf.name}</span>
                      <span className="font-mono text-[#9999AA]">{formatBytes(mf.size)}</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button type="button" size="icon" variant="ghost" disabled={idx === 0} onClick={() => moveMerge(idx, -1)}>
                        <ArrowUp className="h-4 w-4" />
                      </Button>
                      <Button type="button" size="icon" variant="ghost" disabled={idx === mergeFiles.length - 1} onClick={() => moveMerge(idx, 1)}>
                        <ArrowDown className="h-4 w-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        onClick={() => setMergeFiles((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        <Trash2 className="h-4 w-4 text-rose-300" />
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              ))}

              <div className="flex flex-wrap items-center gap-3">
                <select
                  value={targetFormat}
                  onChange={(e) => setTargetFormat(e.target.value as AudioExportFormat)}
                  className="min-h-[44px] rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                >
                  <option value="mp3" disabled={audioSupport.mp3 === false}>Merge to MP3</option>
                  <option value="wav">Merge to WAV (Lossless)</option>
                  <option value="m4a" disabled={audioSupport.m4a === false}>
                    Merge to M4A (AAC) {audioSupport.m4a === false ? '(Unsupported)' : ''}
                  </option>
                  <option value="ogg" disabled={audioSupport.ogg === false}>
                    Merge to OGG (Opus) {audioSupport.ogg === false ? '(Unsupported)' : ''}
                  </option>
                </select>
                <Button
                  type="button"
                  disabled={mergeFiles.length < 2 || isBusy}
                  onClick={handleMerge}
                  className="min-h-[44px]"
                >
                  {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Layers className="h-4 w-4" />}
                  Merge {mergeFiles.length} Tracks
                </Button>
              </div>

              {isBusy && <Progress value={progressPct} />}

              {result && (
                <Card>
                  <CardContent className="space-y-3 p-4 text-xs">
                    <div className="flex justify-between font-semibold text-emerald-300">
                      <span>{result.outputFilename}</span>
                      <span className="font-mono">{formatBytes(result.outputSizeBytes)} · {result.durationSeconds}s</span>
                    </div>
                    <audio src={result.url} controls className="w-full" />
                    <Button
                      type="button"
                      className="min-h-[44px] w-full"
                      onClick={() => triggerValidatedDownload(result.blob, result.outputFilename)}
                    >
                      <Download className="h-4 w-4" />
                      Download Merged Track
                    </Button>
                  </CardContent>
                </Card>
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
