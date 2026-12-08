import * as React from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Download,
  FileAudio,
  FileImage,
  FileVideo,
  Loader2,
  Play,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import {
  getSupportedTargetFormats,
  inspectMediaIdentity,
  type DetectedFileIdentity,
} from '@/engine/formatMatrix';
import {
  decodeStudioImageFile,
  processStudioImage,
  type ImageStudioExportFormat,
} from '@/engine/imageStudioEngine';
import { extractOrConvertAudio, type AudioExportFormat } from '@/engine/audioStudioEngine';
import { runVideoConvertOrTransform, type VideoContainerTarget } from '@/engine/videoStudioEngine';
import type { ExportQualityTier } from '@/engine/imageCodec';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

type UniversalBatchStatus = 'queued' | 'processing' | 'done' | 'failed' | 'unsupported';

interface UniversalBatchJob {
  id: string;
  file: File;
  identity: DetectedFileIdentity;
  status: UniversalBatchStatus;
  progress: number;
  label: string;
  outputUrl?: string;
  outputBlob?: Blob;
  outputFilename?: string;
  outputSizeBytes?: number;
  error?: string;
}

export function UniversalBatchView() {
  const [jobs, setJobs] = React.useState<UniversalBatchJob[]>([]);
  const [imageTarget, setImageTarget] = React.useState<ImageStudioExportFormat>('image/webp');
  const [videoTarget, setVideoTarget] = React.useState<VideoContainerTarget>('mp4-h264');
  const [audioTarget, setAudioTarget] = React.useState<AudioExportFormat>('mp3');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [maxImageWidth, setMaxImageWidth] = React.useState<number>(0);
  const [suffixRule, setSuffixRule] = React.useState('_studio');
  const [isRunning, setIsRunning] = React.useState(false);
  const [isZipping, setIsZipping] = React.useState(false);

  const jobsRef = React.useRef(jobs);
  const cancelActiveRef = React.useRef<(() => void) | null>(null);
  const stopQueueRef = React.useRef(false);

  React.useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);

  React.useEffect(() => {
    return () => {
      stopQueueRef.current = true;
      cancelActiveRef.current?.();
      for (const j of jobsRef.current) {
        if (j.outputUrl) URL.revokeObjectURL(j.outputUrl);
      }
    };
  }, []);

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

  const handleFilesSelected = async (files: File[]) => {
    const newJobs = await Promise.all(
      files.map(async (file): Promise<UniversalBatchJob> => {
        const identity = await inspectMediaIdentity(file);
        const supported =
          identity.canDecodeLocally &&
          (identity.category === 'image' ||
            identity.category === 'video' ||
            identity.category === 'audio');
        return {
          id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          identity,
          status: supported ? 'queued' : 'unsupported',
          progress: 0,
          label: supported ? 'Queued' : 'Unsupported format',
          error: supported ? undefined : identity.unsupportedReason,
        };
      })
    );
    setJobs((prev) => [...prev, ...newJobs]);
  };

  const updateJob = (id: string, patch: Partial<UniversalBatchJob>) => {
    setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  };

  const handleStartQueue = async () => {
    if (isRunning) return;
    stopQueueRef.current = false;
    setIsRunning(true);

    try {
      for (const item of jobsRef.current) {
        if (stopQueueRef.current) break;
        if (item.status !== 'queued' && item.status !== 'failed') continue;

        updateJob(item.id, {
          status: 'processing',
          progress: 8,
          label: 'Reading source...',
          error: undefined,
        });

        try {
          if (item.identity.category === 'image') {
            const dec = await decodeStudioImageFile(item.file);
            try {
              const targetW =
                maxImageWidth > 0 && dec.width > maxImageWidth ? maxImageWidth : undefined;
              const targetH =
                targetW && dec.width > 0
                  ? Math.max(1, Math.round((targetW / dec.width) * dec.height))
                  : undefined;
              const qVal =
                qualityTier === 'maximum' ? 96 : qualityTier === 'high' ? 88 : qualityTier === 'small-file' ? 62 : 78;
              const res = await processStudioImage(dec, {
                targetFormat: imageTarget,
                quality: qVal,
                preserveMetadata: true,
                targetWidth: targetW,
                targetHeight: targetH,
                filenameSuffix: suffixRule,
              });
              updateJob(item.id, {
                status: 'done',
                progress: 100,
                label: `${res.outputWidth}×${res.outputHeight} · ${res.outputFormatLabel}`,
                outputBlob: res.blob,
                outputUrl: res.previewUrl,
                outputFilename: res.outputFilename,
                outputSizeBytes: res.outputSizeBytes,
              });
            } finally {
              URL.revokeObjectURL(dec.originalUrl);
            }
          } else if (item.identity.category === 'video') {
            const res = await runVideoConvertOrTransform(
              item.file,
              {
                targetFormat: videoTarget,
                qualityTier,
              },
              {
                onProgress: (pct, lbl) => updateJob(item.id, { progress: pct, label: lbl }),
                onCancelReady: (fn) => {
                  cancelActiveRef.current = fn;
                },
              }
            );
            const dot = res.outputFilename.lastIndexOf('.');
            const ext = dot > 0 ? res.outputFilename.slice(dot) : '.mp4';
            const srcBase = item.file.name.replace(/\.[^.]+$/, '');
            updateJob(item.id, {
              status: 'done',
              progress: 100,
              label: `${res.outputWidth}×${res.outputHeight} · ${res.formatLabel}`,
              outputBlob: res.blob,
              outputUrl: res.url,
              outputFilename: `${srcBase}${suffixRule}${ext}`,
              outputSizeBytes: res.outputSizeBytes,
            });
          } else if (item.identity.category === 'audio') {
            const res = await extractOrConvertAudio(
              item.file,
              { targetFormat: audioTarget },
              {
                onProgress: (pct, lbl) => updateJob(item.id, { progress: pct, label: lbl }),
                onCancelReady: (fn) => {
                  cancelActiveRef.current = fn;
                },
              }
            );
            const dot = res.outputFilename.lastIndexOf('.');
            const ext = dot > 0 ? res.outputFilename.slice(dot) : '.mp3';
            const srcBase = item.file.name.replace(/\.[^.]+$/, '');
            updateJob(item.id, {
              status: 'done',
              progress: 100,
              label: `${res.formatLabel} · ${res.durationSeconds}s`,
              outputBlob: res.blob,
              outputUrl: res.url,
              outputFilename: `${srcBase}${suffixRule}${ext}`,
              outputSizeBytes: res.outputSizeBytes,
            });
          }
        } catch (err) {
          updateJob(item.id, {
            status: 'failed',
            progress: 0,
            label: 'Failed',
            error: err instanceof Error ? err.message : 'Batch item processing failed.',
          });
        } finally {
          cancelActiveRef.current = null;
        }
      }
    } finally {
      setIsRunning(false);
    }
  };

  const completed = jobs.filter((j) => j.status === 'done' && j.outputBlob && j.outputFilename);
  const queuedOrFailed = jobs.filter((j) => j.status === 'queued' || j.status === 'failed');
  const failed = jobs.filter((j) => j.status === 'failed');

  const handleDownloadZip = async () => {
    if (completed.length === 0) return;
    setIsZipping(true);
    try {
      const zip = new JSZip();
      for (const c of completed) {
        if (c.outputBlob && c.outputFilename) {
          zip.file(c.outputFilename, c.outputBlob);
        }
      }
      const blob = await zip.generateAsync({ type: 'blob' });
      triggerValidatedDownload(blob, `lumamend_batch_studio_${completed.length}.zip`);
    } finally {
      setIsZipping(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">Batch Processor</h1>
          <p className="text-sm text-[#9999AA]">
            Sequential mixed-media conversion, resizing, and compression queue with naming rules, retry, and ZIP packaging.
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {isRunning && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                stopQueueRef.current = true;
                cancelActiveRef.current?.();
              }}
              className="min-h-[44px]"
            >
              Cancel Queue
            </Button>
          )}
          <Button
            type="button"
            disabled={isRunning || queuedOrFailed.length === 0}
            onClick={handleStartQueue}
            className="min-h-[44px]"
          >
            {isRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Run Queue ({queuedOrFailed.length})
          </Button>
          {completed.length > 0 && (
            <Button
              type="button"
              variant="secondary"
              disabled={isZipping}
              onClick={handleDownloadZip}
              className="min-h-[44px]"
            >
              {isZipping ? <Loader2 className="h-4 w-4 animate-spin" /> : <Archive className="h-4 w-4 text-[#8B5CF6]" />}
              Export ZIP ({completed.length})
            </Button>
          )}
        </div>
      </div>

      {/* Batch Rules */}
      <Card>
        <CardContent className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-5 text-xs">
          <div className="space-y-1">
            <label className="block text-[11px] text-[#9999AA]">Image Target Format</label>
            <select
              value={imageTarget}
              onChange={(e) => setImageTarget(e.target.value as ImageStudioExportFormat)}
              className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-[#F8F8FC]"
            >
              <option value="image/webp">WebP</option>
              <option value="image/avif">AVIF</option>
              <option value="image/png">PNG (Lossless)</option>
              <option value="image/jpeg">JPEG</option>
              <option value="image/gif">GIF</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] text-[#9999AA]">Video Target Format</label>
            <select
              value={videoTarget}
              onChange={(e) => setVideoTarget(e.target.value as VideoContainerTarget)}
              className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-[#F8F8FC]"
            >
              <option value="mp4-h264">MP4 (H.264/AAC)</option>
              <option value="webm-vp9">WebM (VP9/Opus)</option>
              <option value="mov-h264">MOV (H.264/AAC)</option>
              <option value="video-gif">Animated GIF</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] text-[#9999AA]">Audio Target Format</label>
            <select
              value={audioTarget}
              onChange={(e) => setAudioTarget(e.target.value as AudioExportFormat)}
              className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-[#F8F8FC]"
            >
              <option value="mp3" disabled={audioSupport.mp3 === false}>MP3</option>
              <option value="wav">WAV</option>
              <option value="m4a" disabled={audioSupport.m4a === false}>
                M4A (AAC) {audioSupport.m4a === false ? '(Unsupported)' : ''}
              </option>
              <option value="ogg" disabled={audioSupport.ogg === false}>
                OGG (Opus) {audioSupport.ogg === false ? '(Unsupported)' : ''}
              </option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] text-[#9999AA]">Quality &amp; Max Img Width</label>
            <div className="flex gap-1.5">
              <select
                value={qualityTier}
                onChange={(e) => setQualityTier(e.target.value as ExportQualityTier)}
                className="min-h-[44px] flex-1 rounded-xl border border-[#292938] bg-[#0e0e15] px-2 text-[#F8F8FC]"
              >
                <option value="maximum">Max</option>
                <option value="high">High</option>
                <option value="balanced">Balanced</option>
                <option value="small-file">Small</option>
              </select>
              <input
                type="number"
                min={0}
                max={8192}
                placeholder="Native px"
                value={maxImageWidth || ''}
                onChange={(e) => setMaxImageWidth(Math.max(0, Number(e.target.value) || 0))}
                className="min-h-[44px] w-24 rounded-xl border border-[#292938] bg-[#0e0e15] px-2 font-mono text-[#F8F8FC]"
              />
            </div>
          </div>
          <div className="space-y-1">
            <label className="block text-[11px] text-[#9999AA]">Filename Suffix Rule</label>
            <input
              type="text"
              value={suffixRule}
              onChange={(e) => setSuffixRule(e.target.value)}
              placeholder="_studio"
              className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 font-mono text-[#F8F8FC]"
            />
          </div>
        </CardContent>
      </Card>

      <Dropzone
        accept="image/*,video/*,audio/*"
        multiple
        compact={jobs.length > 0}
        title="Drop images, videos, and audio into the batch queue"
        subtitle="Processed sequentially to prevent memory crashes, preserving original filename prefixes."
        formatsLabel="MIXED IMAGES · VIDEOS · AUDIO"
        onFilesSelected={(files) => void handleFilesSelected(files)}
      />

      {jobs.length > 0 && (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#9999AA]">
            <span>
              Summary: <strong className="text-[#F8F8FC]">{completed.length}</strong> completed ·{' '}
              <strong className="text-[#F8F8FC]">{queuedOrFailed.length}</strong> pending/retry ·{' '}
              <strong className="text-rose-300">{failed.length}</strong> failed
            </span>
          </div>
          {jobs.map((job) => (
            <Card key={job.id}>
              <CardContent className="p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[#292938] bg-[#191924]">
                      {job.identity.category === 'image' ? (
                        <FileImage className="h-4 w-4 text-[#8B5CF6]" />
                      ) : job.identity.category === 'video' ? (
                        <FileVideo className="h-4 w-4 text-[#6D7CFF]" />
                      ) : (
                        <FileAudio className="h-4 w-4 text-emerald-400" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#F8F8FC]">{job.file.name}</p>
                      <p className="font-mono text-[11px] text-[#9999AA]">
                        {job.identity.formatLabel} · {formatBytes(job.file.size)}
                        {job.outputSizeBytes ? ` → ${formatBytes(job.outputSizeBytes)}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge
                      variant={
                        job.status === 'done'
                          ? 'success'
                          : job.status === 'processing'
                            ? 'blue'
                            : job.status === 'failed' || job.status === 'unsupported'
                              ? 'danger'
                              : 'secondary'
                      }
                    >
                      {job.status === 'done' && <CheckCircle2 className="h-3 w-3" />}
                      {job.status}
                    </Badge>
                    {job.status === 'done' && job.outputBlob && job.outputFilename && (
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => triggerValidatedDownload(job.outputBlob!, job.outputFilename!)}
                      >
                        <Download className="h-3.5 w-3.5 text-emerald-400" />
                        Save
                      </Button>
                    )}
                    {job.status === 'failed' && (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => updateJob(job.id, { status: 'queued', progress: 0, error: undefined })}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                    <Button
                      type="button"
                      size="icon"
                      variant="ghost"
                      onClick={() => {
                        if (job.outputUrl) URL.revokeObjectURL(job.outputUrl);
                        setJobs((prev) => prev.filter((x) => x.id !== job.id));
                      }}
                    >
                      <Trash2 className="h-4 w-4 text-[#9999AA]" />
                    </Button>
                  </div>
                </div>

                {(job.status === 'processing' || job.status === 'done') && (
                  <div className="space-y-1">
                    <div className="flex justify-between font-mono text-[11px] text-[#9999AA]">
                      <span>{job.label}</span>
                      <span>{job.progress}%</span>
                    </div>
                    <Progress value={job.progress} />
                  </div>
                )}

                {job.error && (
                  <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>{job.error}</span>
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
