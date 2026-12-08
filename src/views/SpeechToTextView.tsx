import * as React from 'react';
import {
  Check,
  Copy,
  Download,
  Info,
  Loader2,
  Mic,
  RotateCcw,
  Square,
} from 'lucide-react';
import { AI_MODEL_PROFILES } from '@/engine/modelLicenses';
import { decodeMediaToMono16kPcm } from '@/engine/audioStudioEngine';
import {
  cancelActiveAiJobs,
  runLocalWhisperAsr,
  type WhisperTranscriptionResult,
} from '@/engine/aiLabEngine';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

export function SpeechToTextView() {
  const [file, setFile] = React.useState<File | null>(null);
  const [forceCpu, setForceCpu] = React.useState(false);
  const [isBusy, setIsBusy] = React.useState(false);
  const [progressPct, setProgressPct] = React.useState(0);
  const [progressMsg, setProgressMsg] = React.useState('');
  const [transcript, setTranscript] = React.useState<WhisperTranscriptionResult | null>(null);
  const [editedText, setEditedText] = React.useState('');
  const [copied, setCopied] = React.useState(false);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);

  const handleTranscribe = async () => {
    if (!file || isBusy) return;
    setIsBusy(true);
    setErrorMsg(null);
    setProgressPct(5);
    setProgressMsg('Decoding & resampling audio track to 16 kHz mono PCM...');

    try {
      const { pcm16k } = await decodeMediaToMono16kPcm(file);
      const res = await runLocalWhisperAsr(pcm16k, forceCpu, (ev) => {
        setProgressPct(ev.progressPct);
        setProgressMsg(ev.message);
      });
      setTranscript(res);
      setEditedText(res.text);
      setProgressPct(100);
      setProgressMsg('Transcription completed');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Whisper transcription failed.');
    } finally {
      setIsBusy(false);
    }
  };

  const handleCopy = async () => {
    if (!editedText) return;
    await navigator.clipboard.writeText(editedText);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2000);
  };

  const handleReset = () => {
    setFile(null);
    setTranscript(null);
    setEditedText('');
    setErrorMsg(null);
    setProgressPct(0);
    setProgressMsg('');
  };

  const profile = AI_MODEL_PROFILES.find((p) => p.id === 'whisper-tiny-en');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            AI Speech to Text (Whisper Tiny EN)
          </h1>
          <p className="text-sm text-[#9999AA]">
            Transcribe speech from audio files or video clips into text, SRT, and WebVTT subtitles locally in your browser.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {isBusy ? (
            <Button
              type="button"
              variant="destructive"
              onClick={() => cancelActiveAiJobs()}
              className="min-h-[44px]"
            >
              <Square className="h-4 w-4" />
              Cancel
            </Button>
          ) : (
            file && (
              <Button
                type="button"
                variant="outline"
                onClick={handleReset}
                className="min-h-[44px]"
              >
                <RotateCcw className="h-4 w-4" />
                Reset
              </Button>
            )
          )}
          <Button
            type="button"
            disabled={!file || isBusy}
            onClick={handleTranscribe}
            className="min-h-[44px]"
          >
            {isBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Mic className="h-4 w-4" />}
            Transcribe Audio
          </Button>
        </div>
      </div>

      <Dropzone
        accept="audio/*,video/*,.mp3,.wav,.m4a,.ogg,.flac,.mp4,.mov,.webm,.mkv"
        multiple={false}
        compact={Boolean(file)}
        title="Drop an audio or video file to transcribe English speech"
        subtitle="Whisper Tiny quantized ONNX (~39 MB, Apache-2.0) loads once on demand and never sends your audio to cloud servers."
        formatsLabel="MP3 · WAV · M4A · OGG · FLAC · MP4 · MOV · WEBM"
        error={errorMsg}
        onFilesSelected={(files) => {
          setFile(files[0] ?? null);
          setTranscript(null);
          setEditedText('');
          setErrorMsg(null);
        }}
      />

      {file && (
        <div className="grid gap-6 lg:grid-cols-12">
          <div className="order-1 lg:col-span-4 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base truncate">{file.name}</CardTitle>
                <CardDescription className="font-mono text-[11px]">{formatBytes(file.size)}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <label className="flex min-h-[44px] items-center justify-between rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 cursor-pointer">
                  <span>Force CPU WASM Fallback</span>
                  <input
                    type="checkbox"
                    checked={forceCpu}
                    onChange={(e) => setForceCpu(e.target.checked)}
                    className="h-4 w-4 accent-[#8B5CF6]"
                  />
                </label>

                {profile && (
                  <div className="space-y-1 rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-[11px] text-[#9999AA]">
                    <p className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
                      <Info className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      {profile.name}
                    </p>
                    <p>License: {profile.license} · Size: {profile.downloadSize}</p>
                    <p>Hardware: {profile.supportedHardware}</p>
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          <div className="order-2 lg:col-span-8 space-y-4 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle className="text-base">Transcript &amp; Subtitles</CardTitle>
                    {transcript && (
                      <CardDescription className="font-mono text-[11px]">
                        {transcript.chunks.length} segments · {transcript.inferenceTimeMs} ms ·{' '}
                        {transcript.provider.toUpperCase()}
                      </CardDescription>
                    )}
                  </div>
                  {transcript && (
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" size="sm" variant="outline" onClick={handleCopy}>
                        {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                        {copied ? 'Copied' : 'Copy'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() =>
                          triggerValidatedDownload(
                            new Blob([editedText], { type: 'text/plain;charset=utf-8' }),
                            `${file.name.replace(/\.[^.]+$/, '')}_transcript.txt`
                          )
                        }
                      >
                        <Download className="h-3.5 w-3.5" />
                        .TXT
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          triggerValidatedDownload(
                            new Blob([transcript.srtText], { type: 'text/plain;charset=utf-8' }),
                            `${file.name.replace(/\.[^.]+$/, '')}.srt`
                          )
                        }
                      >
                        .SRT
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          triggerValidatedDownload(
                            new Blob([transcript.vttText], { type: 'text/vtt;charset=utf-8' }),
                            `${file.name.replace(/\.[^.]+$/, '')}.vtt`
                          )
                        }
                      >
                        .VTT
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-3">
                {isBusy && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-xs text-[#9999AA]">
                      <span>{progressMsg}</span>
                      <span>{progressPct}%</span>
                    </div>
                    <Progress value={progressPct} />
                  </div>
                )}

                <textarea
                  value={editedText}
                  onChange={(e) => setEditedText(e.target.value)}
                  placeholder="Click 'Transcribe Audio' above to generate transcript and subtitles..."
                  rows={10}
                  className="w-full rounded-xl border border-[#292938] bg-[#0e0e15] p-3 text-sm leading-relaxed text-[#F8F8FC] focus:border-[#8B5CF6] focus:outline-none"
                />

                {transcript && transcript.chunks.length > 0 && (
                  <div className="space-y-1.5 max-h-48 overflow-y-auto">
                    {transcript.chunks.map((c, idx) => (
                      <div key={idx} className="flex items-start gap-2 rounded-lg border border-[#292938] bg-[#0e0e15] px-3 py-1.5 text-xs">
                        <Badge variant="secondary" className="font-mono text-[10px] shrink-0">
                          {Number((c.timestamp[0] ?? 0).toFixed(1))}s
                        </Badge>
                        <span className="text-[#F8F8FC]">{c.text}</span>
                      </div>
                    ))}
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
