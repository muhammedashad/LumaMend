import * as React from 'react';
import {
  CheckCircle2,
  Download,
  FileAudio,
  Loader2,
  Music,
  RotateCcw,
} from 'lucide-react';
import { getSupportedTargetFormats } from '@/engine/formatMatrix';
import {
  extractOrConvertAudio,
  inspectAudioSource,
  type AudioExportFormat,
  type AudioSourceInspection,
  type ProcessedAudioResult,
} from '@/engine/audioStudioEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

const AUDIO_FORMATS: Array<{ id: AudioExportFormat; label: string; hint: string }> = [
  { id: 'mp3', label: 'MP3', hint: 'Universal · LAME WASM' },
  { id: 'wav', label: 'WAV', hint: 'Lossless 16-bit PCM' },
  { id: 'm4a', label: 'M4A (AAC)', hint: 'Compact stereo AAC' },
  { id: 'ogg', label: 'OGG (Opus)', hint: 'High efficiency Opus' },
  { id: 'flac', label: 'FLAC', hint: 'Lossless (if supported)' },
];

export function AudioExtractorView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [info, setInfo] = React.useState<AudioSourceInspection | null>(null);
  const [targetFormat, setTargetFormat] = React.useState<AudioExportFormat>('mp3');
  const [bitrateKbps, setBitrateKbps] = React.useState<96 | 128 | 192 | 256 | 320>(192);
  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressLabel, setProgressLabel] = React.useState('');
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
    setResult(null);
    setErrorMsg(null);
    setProgressPct(0);
    setProgressLabel('');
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
      const inspected = await inspectAudioSource(f);
      setInfo(inspected);
    } catch (err) {
      setInfo(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read audio track.');
    }
  };

  const handleExtract = async () => {
    if (!file || !info || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(8);
    setProgressLabel('Extracting audio track...');
    if (result?.url) URL.revokeObjectURL(result.url);
    setResult(null);

    try {
      const res = await extractOrConvertAudio(
        file,
        { targetFormat, bitrateKbps },
        {
          onProgress: (p, l) => {
            setProgressPct(p);
            setProgressLabel(l);
          },
        }
      );
      setResult(res);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Audio extraction failed.');
    } finally {
      setIsBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            Video to MP3 &amp; Audio Extractor
          </h1>
          <p className="text-sm text-[#9999AA]">
            Extract crisp MP3, WAV, M4A (AAC), OGG, or FLAC tracks from any video or audio file in your browser.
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
            onClick={handleExtract}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Music className="h-4 w-4" />}
            Extract / Convert Audio
          </Button>
        </div>
      </div>

      <Dropzone
        accept="video/*,audio/*,.mp4,.mov,.webm,.mkv,.mp3,.wav,.m4a,.ogg,.flac,.aac"
        multiple={false}
        compact={Boolean(file)}
        title="Drop a video or audio file to extract clean audio"
        subtitle="Decodes audio streams locally via Mediabunny and encodes MP3 via MPL-2.0 @mediabunny/mp3-encoder."
        formatsLabel="MP4 · MOV · WEBM · MKV · MP3 · WAV · M4A · OGG · FLAC"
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
                  {info.sourceContainer} · {info.audioCodec ?? 'Audio'} · {info.sampleRate} Hz ·{' '}
                  {info.channels}ch · {info.durationSeconds}s · {formatBytes(info.fileSizeBytes)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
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
                  <div className="space-y-3 rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-4 text-xs">
                    <div className="flex items-center justify-between font-semibold text-emerald-300">
                      <span className="flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4" />
                        {result.formatLabel} Validated
                      </span>
                      <span className="font-mono">
                        {formatBytes(result.originalSizeBytes)} → {formatBytes(result.outputSizeBytes)}
                      </span>
                    </div>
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
                <CardTitle className="text-base">Audio Export Options</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4 text-xs">
                <div className="grid grid-cols-2 gap-2">
                  {AUDIO_FORMATS.map((f) => {
                    const isSupported = audioSupport[f.id] !== false;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        disabled={!isSupported}
                        onClick={() => isSupported && setTargetFormat(f.id)}
                        className={`min-h-[44px] rounded-xl border px-3 py-2 text-left transition-colors ${
                          !isSupported
                            ? 'cursor-not-allowed opacity-45 border-[#292938] bg-[#0a0a0f] text-[#9999AA]'
                            : targetFormat === f.id
                              ? 'cursor-pointer border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                              : 'cursor-pointer border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC]'
                        }`}
                      >
                        <span className="block font-semibold">
                          {f.label} {!isSupported ? '(Unsupported)' : ''}
                        </span>
                        <span className="block text-[10px] opacity-80">
                          {isSupported ? f.hint : 'Browser encoder unavailable'}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {targetFormat !== 'wav' && targetFormat !== 'flac' && (
                  <div className="space-y-1">
                    <label className="block text-[11px] text-[#9999AA]">Audio Bitrate</label>
                    <select
                      value={bitrateKbps}
                      onChange={(e) => setBitrateKbps(Number(e.target.value) as typeof bitrateKbps)}
                      className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                    >
                      <option value={96}>96 kbps (Compact Voice)</option>
                      <option value={128}>128 kbps (Standard)</option>
                      <option value={192}>192 kbps (High Quality)</option>
                      <option value={256}>256 kbps (Archival)</option>
                      <option value={320}>320 kbps (Max MP3)</option>
                    </select>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
