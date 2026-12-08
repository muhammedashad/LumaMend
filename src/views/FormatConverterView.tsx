import * as React from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  Archive,
  ArrowRight,
  CheckCircle2,
  Download,
  FileAudio,
  FileImage,
  FileVideo,
  Info,
  Loader2,
  Play,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import {
  getSupportedTargetFormats,
  inspectMediaIdentity,
  type DetectedFileIdentity,
  type TargetFormatOption,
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';

interface QueueFileEntry {
  id: string;
  file: File;
  identity: DetectedFileIdentity;
  targetId: string;
  status: 'ready' | 'processing' | 'done' | 'error' | 'unsupported';
  progress: number;
  progressLabel: string;
  outputUrl?: string;
  outputBlob?: Blob;
  outputFilename?: string;
  outputSizeBytes?: number;
  notes?: string;
  error?: string;
}

export function FormatConverterView() {
  const [targets, setTargets] = React.useState<{
    image: TargetFormatOption[];
    video: TargetFormatOption[];
    audio: TargetFormatOption[];
  } | null>(null);
  const [items, setItems] = React.useState<QueueFileEntry[]>([]);
  const [formatQuery, setFormatQuery] = React.useState('');
  const [qualityTier, setQualityTier] = React.useState<ExportQualityTier>('high');
  const [preserveMetadata, setPreserveMetadata] = React.useState(true);
  const [allowDirectCopy, setAllowDirectCopy] = React.useState(true);
  const [isRunning, setIsRunning] = React.useState(false);
  const [isZipping, setIsZipping] = React.useState(false);

  const itemsRef = React.useRef(items);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  React.useEffect(() => {
    void getSupportedTargetFormats().then(setTargets);
    return () => {
      for (const it of itemsRef.current) {
        if (it.outputUrl) URL.revokeObjectURL(it.outputUrl);
      }
    };
  }, []);

  const pickDefaultTarget = React.useCallback(
    (id: DetectedFileIdentity, map: typeof targets): string => {
      if (!map) return 'image/webp';
      if (id.category === 'image') {
        const preferred = id.detectedFormat === 'webp' ? 'image/png' : 'image/webp';
        return map.image.find((o) => o.id === preferred && o.supported)?.id ??
          map.image.find((o) => o.supported)?.id ??
          'image/png';
      }
      if (id.category === 'video') {
        const preferred = id.detectedFormat === 'webm' ? 'mp4-h264' : 'webm-vp9';
        return map.video.find((o) => o.id === preferred && o.supported)?.id ??
          map.video.find((o) => o.supported)?.id ??
          '';
      }
      if (id.category === 'audio') {
        const preferred = id.detectedFormat === 'mp3' ? 'audio-wav' : 'audio-mp3';
        return map.audio.find((o) => o.id === preferred && o.supported)?.id ??
          map.audio.find((o) => o.supported)?.id ??
          'audio-wav';
      }
      return '';
    },
    []
  );

  const handleFilesSelected = async (files: File[]) => {
    const map = targets ?? (await getSupportedTargetFormats());
    if (!targets) setTargets(map);

    const detected = await Promise.all(
      files.map(async (file): Promise<QueueFileEntry> => {
        const identity = await inspectMediaIdentity(file);
        const canConvert =
          identity.canDecodeLocally &&
          (identity.category === 'image' || identity.category === 'video' || identity.category === 'audio');
        return {
          id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          identity,
          targetId: pickDefaultTarget(identity, map),
          status: canConvert ? 'ready' : 'unsupported',
          progress: 0,
          progressLabel: canConvert ? 'Ready to convert' : 'Unsupported in browser pipeline',
          error: canConvert ? undefined : identity.unsupportedReason,
        };
      })
    );
    setItems((prev) => [...prev, ...detected]);
  };

  const updateItem = (id: string, patch: Partial<QueueFileEntry>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const getEligibleTargetsFor = (cat: DetectedFileIdentity['category']): TargetFormatOption[] => {
    if (!targets) return [];
    const list =
      cat === 'image'
        ? targets.image
        : cat === 'video'
          ? [...targets.video, ...targets.audio]
          : cat === 'audio'
            ? targets.audio
            : [];
    const q = formatQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (opt) =>
        opt.label.toLowerCase().includes(q) ||
        opt.extension.toLowerCase().includes(q) ||
        opt.notes.toLowerCase().includes(q)
    );
  };

  const handleConvertAll = async () => {
    if (isRunning) return;
    setIsRunning(true);
    try {
      for (const item of itemsRef.current) {
        if (item.status !== 'ready' && item.status !== 'error') continue;
        if (!item.targetId) continue;

        updateItem(item.id, {
          status: 'processing',
          progress: 10,
          progressLabel: 'Decoding source metadata...',
          error: undefined,
        });

        try {
          if (item.identity.category === 'image') {
            const decoded = await decodeStudioImageFile(item.file);
            try {
              const qVal =
                qualityTier === 'maximum' ? 96 : qualityTier === 'high' ? 88 : qualityTier === 'small-file' ? 62 : 78;
              const res = await processStudioImage(decoded, {
                targetFormat: item.targetId as ImageStudioExportFormat,
                quality: qVal,
                preserveMetadata,
              });
              updateItem(item.id, {
                status: 'done',
                progress: 100,
                progressLabel: `Converted to ${res.outputFormatLabel} (${res.outputWidth}×${res.outputHeight})`,
                outputBlob: res.blob,
                outputUrl: res.previewUrl,
                outputFilename: res.outputFilename,
                outputSizeBytes: res.outputSizeBytes,
                notes: res.warnings[0],
              });
            } finally {
              URL.revokeObjectURL(decoded.originalUrl);
            }
          } else if (item.targetId.startsWith('audio-')) {
            const fmt = item.targetId.replace('audio-', '') as AudioExportFormat;
            const res = await extractOrConvertAudio(
              item.file,
              {
                targetFormat: fmt,
                bitrateKbps: qualityTier === 'maximum' ? 320 : qualityTier === 'small-file' ? 128 : 192,
              },
              {
                onProgress: (pct, label) => updateItem(item.id, { progress: pct, progressLabel: label }),
              }
            );
            updateItem(item.id, {
              status: 'done',
              progress: 100,
              progressLabel: `${res.formatLabel} · ${res.durationSeconds}s`,
              outputBlob: res.blob,
              outputUrl: res.url,
              outputFilename: res.outputFilename,
              outputSizeBytes: res.outputSizeBytes,
            });
          } else if (item.identity.category === 'video') {
            const res = await runVideoConvertOrTransform(
              item.file,
              {
                targetFormat: item.targetId as VideoContainerTarget,
                qualityTier,
                allowDirectStreamCopy: allowDirectCopy,
              },
              {
                onProgress: (pct, label) => updateItem(item.id, { progress: pct, progressLabel: label }),
              }
            );
            updateItem(item.id, {
              status: 'done',
              progress: 100,
              progressLabel: res.didDirectStreamCopy
                ? `${res.formatLabel} · Direct Stream Copy`
                : `${res.formatLabel} · ${res.outputWidth}×${res.outputHeight}`,
              outputBlob: res.blob,
              outputUrl: res.url,
              outputFilename: res.outputFilename,
              outputSizeBytes: res.outputSizeBytes,
            });
          }
        } catch (err) {
          updateItem(item.id, {
            status: 'error',
            progress: 0,
            progressLabel: 'Conversion failed',
            error: err instanceof Error ? err.message : 'Conversion failed unexpectedly.',
          });
        }
      }
    } finally {
      setIsRunning(false);
    }
  };

  const completed = items.filter((i) => i.status === 'done' && i.outputBlob && i.outputFilename);
  const convertibleCount = items.filter((i) => i.status === 'ready' || i.status === 'error').length;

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
      triggerValidatedDownload(blob, `lumamend_converted_${completed.length}.zip`);
    } finally {
      setIsZipping(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            Universal Format Converter
          </h1>
          <p className="text-sm text-[#9999AA]">
            Auto-detect images, videos, and audio codecs locally and convert batches across verified formats.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={isRunning || convertibleCount === 0}
            onClick={handleConvertAll}
            className="min-h-[44px]"
          >
            {isRunning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
            Convert Queue ({convertibleCount})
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
              Download ZIP ({completed.length})
            </Button>
          )}
          {items.length > 0 && !isRunning && (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                for (const it of items) {
                  if (it.outputUrl) URL.revokeObjectURL(it.outputUrl);
                }
                setItems([]);
              }}
              className="min-h-[44px]"
            >
              <RotateCcw className="h-4 w-4" />
              Reset
            </Button>
          )}
        </div>
      </div>

      {/* Conversion Controls & Filter Bar */}
      <Card>
        <CardContent className="grid gap-4 p-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#9999AA]">Filter Target Formats</label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-[#9999AA]" />
              <input
                type="text"
                value={formatQuery}
                onChange={(e) => setFormatQuery(e.target.value)}
                placeholder="Search MP4, WebP, MP3, GIF..."
                className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] pl-9 pr-3 text-sm text-[#F8F8FC] placeholder:text-[#9999AA]/60 focus:border-[#8B5CF6] focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-[#9999AA]">Quality Tier</label>
            <select
              value={qualityTier}
              onChange={(e) => setQualityTier(e.target.value as ExportQualityTier)}
              className="min-h-[44px] w-full rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-sm text-[#F8F8FC]"
            >
              <option value="maximum">Maximum Quality</option>
              <option value="high">High Quality (Default)</option>
              <option value="balanced">Balanced Size</option>
              <option value="small-file">Small File</option>
            </select>
          </div>

          <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 text-xs text-[#F8F8FC] cursor-pointer">
            <span>Prefer Direct Stream Copy (Video)</span>
            <input
              type="checkbox"
              checked={allowDirectCopy}
              onChange={(e) => setAllowDirectCopy(e.target.checked)}
              className="h-4 w-4 accent-[#8B5CF6]"
            />
          </label>

          <label className="flex min-h-[44px] items-center justify-between gap-3 rounded-xl border border-[#292938] bg-[#0e0e15] px-3 py-2 text-xs text-[#F8F8FC] cursor-pointer">
            <span>Preserve Image Metadata</span>
            <input
              type="checkbox"
              checked={preserveMetadata}
              onChange={(e) => setPreserveMetadata(e.target.checked)}
              className="h-4 w-4 accent-[#8B5CF6]"
            />
          </label>
        </CardContent>
      </Card>

      <Dropzone
        accept="image/*,video/*,audio/*,.png,.jpg,.jpeg,.webp,.avif,.gif,.bmp,.ico,.tiff,.tif,.svg,.mp4,.mov,.webm,.mkv,.mp3,.wav,.m4a,.ogg,.flac,.aac"
        multiple
        compact={items.length > 0}
        title="Drop any image, video, or audio files"
        subtitle="Automatically detects format, codec, dimensions, and supported conversion targets locally."
        formatsLabel="PNG · JPG · WEBP · AVIF · GIF · BMP · TIFF · SVG · MP4 · MOV · WEBM · MKV · MP3 · WAV · OGG · M4A · FLAC"
        onFilesSelected={(files) => void handleFilesSelected(files)}
      />

      {items.length > 0 && (
        <div className="space-y-3">
          {items.map((item) => {
            const eligible = getEligibleTargetsFor(item.identity.category);
            return (
              <Card key={item.id}>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#292938] bg-[#191924]">
                        {item.identity.category === 'image' ? (
                          <FileImage className="h-5 w-5 text-[#8B5CF6]" />
                        ) : item.identity.category === 'video' ? (
                          <FileVideo className="h-5 w-5 text-[#6D7CFF]" />
                        ) : item.identity.category === 'audio' ? (
                          <FileAudio className="h-5 w-5 text-emerald-400" />
                        ) : (
                          <AlertCircle className="h-5 w-5 text-amber-400" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <CardTitle className="truncate text-sm">{item.file.name}</CardTitle>
                        <CardDescription className="truncate font-mono text-[11px]">
                          {item.identity.formatLabel} · {formatBytes(item.file.size)}
                          {item.identity.details.width && item.identity.details.height
                            ? ` · ${item.identity.details.width}×${item.identity.details.height}`
                            : ''}
                          {item.identity.details.videoCodec ? ` · ${item.identity.details.videoCodec}` : ''}
                          {item.identity.details.audioCodec ? ` · audio:${item.identity.details.audioCodec}` : ''}
                        </CardDescription>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {item.identity.canDecodeLocally && eligible.length > 0 && (
                        <div className="flex items-center gap-2">
                          <ArrowRight className="h-3.5 w-3.5 text-[#9999AA]" />
                          <select
                            aria-label={`Target format for ${item.file.name}`}
                            value={item.targetId}
                            disabled={isRunning}
                            onChange={(e) =>
                              updateItem(item.id, { targetId: e.target.value, status: 'ready', progress: 0 })
                            }
                            className="min-h-[44px] rounded-xl border border-[#292938] bg-[#0e0e15] px-3 text-xs text-[#F8F8FC]"
                          >
                            {eligible.map((opt) => (
                              <option key={opt.id} value={opt.id} disabled={!opt.supported}>
                                {opt.label} {!opt.supported ? '(Unavailable)' : ''}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {item.status === 'done' && item.outputBlob && item.outputFilename && (
                        <Button
                          type="button"
                          size="sm"
                          variant="secondary"
                          className="min-h-[44px]"
                          onClick={() => triggerValidatedDownload(item.outputBlob!, item.outputFilename!)}
                        >
                          <Download className="h-3.5 w-3.5 text-emerald-400" />
                          Download ({formatBytes(item.outputSizeBytes ?? 0)})
                        </Button>
                      )}

                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        aria-label={`Remove ${item.file.name}`}
                        onClick={() => {
                          if (item.outputUrl) URL.revokeObjectURL(item.outputUrl);
                          setItems((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                      >
                        <Trash2 className="h-4 w-4 text-[#9999AA]" />
                      </Button>
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-2 pt-0">
                  {(item.status === 'processing' || item.status === 'done') && (
                    <div className="space-y-1">
                      <div className="flex justify-between font-mono text-[11px] text-[#9999AA]">
                        <span className="flex items-center gap-1.5">
                          {item.status === 'done' && <CheckCircle2 className="h-3 w-3 text-emerald-400" />}
                          {item.progressLabel}
                        </span>
                        <span>{item.progress}%</span>
                      </div>
                      <Progress value={item.progress} />
                    </div>
                  )}

                  {item.notes && (
                    <div className="flex items-start gap-2 rounded-xl border border-[#292938] bg-[#0d0d14] px-3 py-2 text-xs text-[#9999AA]">
                      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#6D7CFF]" />
                      <span>{item.notes}</span>
                    </div>
                  )}

                  {item.error && (
                    <div className="space-y-1.5 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                      <p className="font-medium">{item.error}</p>
                      {item.identity.suggestedAlternatives.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-[#9999AA]">Compatible alternatives:</span>
                          {item.identity.suggestedAlternatives.slice(0, 4).map((alt) => (
                            <Badge key={alt} variant="secondary" className="text-[10px]">
                              {alt}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
