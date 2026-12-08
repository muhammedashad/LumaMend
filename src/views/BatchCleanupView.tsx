import * as React from 'react';
import JSZip from 'jszip';
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  Download,
  FileImage,
  FileVideo,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  analyzeImageWatermark,
  decodeImageFile,
  processDecodedImage,
  validateImageFile,
  type ImageInspectionReport,
} from '@/engine/imagePipeline';
import {
  buildVideoExportPlan,
  inspectAndDetectVideo,
  processVideoFile,
  validateVideoFile,
  type VideoInspectionComparison,
  type VideoJobController,
} from '@/engine/videoPipeline';
import type { WatermarkCalibration } from '@/engine/types';
import type { LumaMendPreferences, RecentJobEntry } from '@/lib/storage';
import {
  createSyntheticWatermarkedImageFile,
  createSyntheticWatermarkedVideoFile,
} from '@/lib/sampleGenerator';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';
import { Dropzone } from '@/components/studio/Dropzone';
import { QualityInspectionPanel } from '@/components/studio/QualityInspectionPanel';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';

type BatchJobStatus =
  | 'queued'
  | 'processing'
  | 'paused'
  | 'completed'
  | 'unsupported'
  | 'failed';

interface BatchJobItem {
  id: string;
  file: File;
  mediaKind: 'image' | 'video' | 'unsupported';
  status: BatchJobStatus;
  progress: number;
  progressLabel: string;
  variantLabel?: string;
  dimensionsLabel?: string;
  error?: string;
  outputUrl?: string;
  outputBlob?: Blob;
  outputFilename?: string;
  outputSizeBytes?: number;
  imageReport?: ImageInspectionReport;
  videoReport?: VideoInspectionComparison;
  showInspection?: boolean;
}

interface BatchCleanupViewProps {
  preferences: LumaMendPreferences;
  pendingFiles: File[];
  onConsumePendingFiles: () => void;
  onJobCompleted: (entry: RecentJobEntry) => void;
}

export function BatchCleanupView({
  preferences,
  pendingFiles,
  onConsumePendingFiles,
  onJobCompleted,
}: BatchCleanupViewProps) {
  const [jobs, setJobs] = React.useState<BatchJobItem[]>([]);
  const [isQueueRunning, setIsQueueRunning] = React.useState(false);
  const [isZipping, setIsZipping] = React.useState(false);

  const jobsRef = React.useRef(jobs);
  React.useEffect(() => {
    jobsRef.current = jobs;
  }, [jobs]);
  const activeVideoControllerRef = React.useRef<VideoJobController | null>(null);
  const activeJobIdRef = React.useRef<string | null>(null);
  const abortQueueRef = React.useRef(false);

  React.useEffect(() => {
    return () => {
      abortQueueRef.current = true;
      activeVideoControllerRef.current?.cancel();
      for (const job of jobsRef.current) {
        if (job.outputUrl) URL.revokeObjectURL(job.outputUrl);
      }
    };
  }, []);

  const enqueueFiles = React.useCallback((files: File[]) => {
    const additions: BatchJobItem[] = files.map((file) => {
      const imgCheck = validateImageFile(file);
      if (imgCheck.valid) {
        return {
          id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          mediaKind: 'image',
          status: 'queued',
          progress: 0,
          progressLabel: 'Waiting in queue',
        };
      }
      const vidCheck = validateVideoFile(file);
      if (vidCheck.valid) {
        return {
          id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
          file,
          mediaKind: 'video',
          status: 'queued',
          progress: 0,
          progressLabel: 'Waiting in queue',
        };
      }
      return {
        id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        file,
        mediaKind: 'unsupported',
        status: 'unsupported',
        progress: 0,
        progressLabel: 'Unsupported file format',
        error: `Unsupported file "${file.name}". Supported: PNG, JPG, JPEG, WebP, MP4, MOV, WebM.`,
      };
    });

    setJobs((prev) => [...prev, ...additions]);
  }, []);

  React.useEffect(() => {
    if (pendingFiles.length > 0) {
      const incoming = [...pendingFiles];
      onConsumePendingFiles();
      const t = window.setTimeout(() => enqueueFiles(incoming), 0);
      return () => window.clearTimeout(t);
    }
  }, [pendingFiles, onConsumePendingFiles, enqueueFiles]);

  const updateJob = (id: string, patch: Partial<BatchJobItem>) => {
    setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  };

  const runSingleJob = async (job: BatchJobItem) => {
    activeJobIdRef.current = job.id;
    updateJob(job.id, {
      status: 'processing',
      progress: 5,
      progressLabel:
        job.mediaKind === 'image'
          ? 'Decoding & detecting watermark...'
          : 'Inspecting stream & sampling frames...',
      error: undefined,
    });

    try {
      if (job.mediaKind === 'image') {
        const decoded = await decodeImageFile(job.file);
        try {
          const detection = analyzeImageWatermark(decoded, preferences.defaultVariant);
          updateJob(job.id, {
            progress: 45,
            dimensionsLabel: `${decoded.width}×${decoded.height}`,
            variantLabel: detection.selectedVariantName,
            progressLabel: 'Reconstructing lossless pixels...',
          });

          if (detection.status !== 'detected-validated') {
            updateJob(job.id, {
              status: 'unsupported',
              progress: 0,
              progressLabel:
                detection.status === 'uncertain-calibration-recommended'
                  ? 'Low confidence — use Image Cleaner manual mask review'
                  : 'No supported watermark detected',
              error: detection.reason,
            });
            return;
          }

          const calibration: WatermarkCalibration = {
            variantId: preferences.defaultVariant,
            anchor: detection.candidates[0]?.corner ?? 'bottom-right',
            offsetX: 0,
            offsetY: 0,
            scale: detection.scale,
            alphaGain: detection.recommendedAlphaGain,
            maxAlphaClamp: 0.95,
            edgeDeringing: preferences.defaultEdgeDeringing,
            blendingSpace: preferences.defaultBlendingSpace,
            reconstructionQuality: preferences.defaultReconstructionQuality,
            edgeRemoval: preferences.defaultEdgeRemoval,
            textureMatching: preferences.defaultTextureMatching,
            maskExpansion: preferences.defaultMaskExpansion,
            backgroundType: preferences.defaultBackgroundType,
          };

          const result = await processDecodedImage(
            decoded,
            calibration,
            detection,
            preferences.defaultImageFormat
          );

          if (!result.blob || result.blob.size === 0) {
            throw new Error('Image export failed: Blob size is 0 bytes.');
          }

          updateJob(job.id, {
            status: 'completed',
            progress: 100,
            progressLabel: result.report.isLosslessExport
              ? 'Completed · Lossless PNG'
              : 'Completed',
            outputUrl: result.url,
            outputBlob: result.blob,
            outputFilename: result.report.outputFilename,
            outputSizeBytes: result.report.outputSizeBytes,
            imageReport: result.report,
          });

          onJobCompleted({
            id: job.id,
            filename: job.file.name,
            outputFilename: result.report.outputFilename,
            mediaKind: 'image',
            dimensions: `${result.report.outputWidth}×${result.report.outputHeight}`,
            variantName: detection.selectedVariantName,
            qualityStatus: result.report.isLosslessExport
              ? 'Lossless PNG'
              : 'High Quality',
            processedAt: Date.now(),
            sizeBytes: result.report.outputSizeBytes,
          });
        } finally {
          URL.revokeObjectURL(decoded.originalUrl);
        }
      } else if (job.mediaKind === 'video') {
        const { metadata, detection } = await inspectAndDetectVideo(
          job.file,
          preferences.defaultVariant
        );
        updateJob(job.id, {
          progress: 12,
          dimensionsLabel: `${metadata.width}×${metadata.height} · ${metadata.fps}fps`,
          variantLabel: detection.selectedVariantName,
          progressLabel: 'Building WebCodecs stream plan...',
        });

        if (detection.status !== 'detected-validated') {
          updateJob(job.id, {
            status: 'unsupported',
            progress: 0,
            progressLabel:
              detection.status === 'uncertain-calibration-recommended'
                ? 'Low confidence — use Video Cleaner manual override'
                : 'No supported watermark detected',
            error: detection.reason,
          });
          return;
        }

        const plan = await buildVideoExportPlan(
          metadata,
          preferences.videoQualityPreference,
          preferences.videoContainerPreference,
          preferences.preserveAudioPassthrough
        );

        const calibration: WatermarkCalibration = {
          variantId: preferences.defaultVariant,
          anchor: detection.candidates[0]?.corner ?? 'bottom-right',
          offsetX: 0,
          offsetY: 0,
          scale: detection.scale,
          alphaGain: detection.recommendedAlphaGain,
          maxAlphaClamp: 0.95,
          edgeDeringing: preferences.defaultEdgeDeringing,
          blendingSpace: preferences.defaultBlendingSpace,
          reconstructionQuality: preferences.defaultReconstructionQuality,
          edgeRemoval: preferences.defaultEdgeRemoval,
          textureMatching: preferences.defaultTextureMatching,
          maskExpansion: preferences.defaultMaskExpansion,
          backgroundType: preferences.defaultBackgroundType,
        };

        const out = await processVideoFile(
          job.file,
          metadata,
          plan,
          calibration,
          detection,
          {
            trackDynamicCorner: detection.selectedVariant === 'flow-veo-wordmark',
            onControllerReady: (ctrl) => {
              activeVideoControllerRef.current = ctrl;
            },
            onProgress: (p) => {
              updateJob(job.id, {
                progress: Math.max(12, Math.round(12 + p.progress * 86)),
                progressLabel: `Frame ${p.processedFrames}/${p.estimatedTotalFrames} (${p.remainingFrames} left)`,
              });
            },
          }
        );

        if (!out.blob || out.blob.size === 0 || !out.comparison.outputVideoDecodable) {
          throw new Error('Video export verification failed: invalid or empty MP4.');
        }

        updateJob(job.id, {
          status: 'completed',
          progress: 100,
          progressLabel: `Completed · ${out.comparison.losslessStatusLabel}`,
          outputUrl: out.url,
          outputBlob: out.blob,
          outputFilename: out.comparison.outputFilename,
          outputSizeBytes: out.comparison.outputSizeBytes,
          videoReport: out.comparison,
        });

        onJobCompleted({
          id: job.id,
          filename: job.file.name,
          outputFilename: out.comparison.outputFilename,
          mediaKind: 'video',
          dimensions: `${out.comparison.outputWidth}×${out.comparison.outputHeight}`,
          variantName: detection.selectedVariantName,
          qualityStatus: out.comparison.losslessStatusLabel,
          processedAt: Date.now(),
          sizeBytes: out.comparison.outputSizeBytes,
        });
      }
    } catch (err) {
      updateJob(job.id, {
        status: 'failed',
        progress: 0,
        progressLabel: 'Processing failed',
        error: err instanceof Error ? err.message : 'Unknown processing error.',
      });
    } finally {
      activeVideoControllerRef.current = null;
      activeJobIdRef.current = null;
    }
  };

  const handleStartQueue = async () => {
    if (isQueueRunning) return;
    abortQueueRef.current = false;
    setIsQueueRunning(true);
    try {
      while (!abortQueueRef.current) {
        const nextJob = jobsRef.current.find((j) => j.status === 'queued');
        if (!nextJob) break;
        await runSingleJob(nextJob);
      }
    } finally {
      setIsQueueRunning(false);
    }
  };

  const handleRetryFailed = () => {
    setJobs((prev) =>
      prev.map((j) =>
        j.status === 'failed'
          ? { ...j, status: 'queued', progress: 0, progressLabel: 'Queued for retry', error: undefined }
          : j
      )
    );
  };

  const handlePauseOrResumeActive = () => {
    const ctrl = activeVideoControllerRef.current;
    const activeId = activeJobIdRef.current;
    if (!ctrl || !activeId) return;
    if (ctrl.isPaused()) {
      ctrl.resume();
      updateJob(activeId, { status: 'processing', progressLabel: 'Resumed...' });
    } else {
      ctrl.pause();
      updateJob(activeId, { status: 'paused', progressLabel: 'Paused by user' });
    }
  };

  const handleRemoveJob = (id: string) => {
    if (activeJobIdRef.current === id) {
      activeVideoControllerRef.current?.cancel();
    }
    const target = jobs.find((j) => j.id === id);
    if (target?.outputUrl) URL.revokeObjectURL(target.outputUrl);
    setJobs((prev) => prev.filter((j) => j.id !== id));
  };

  const handleDownloadOne = (job: BatchJobItem) => {
    if (!job.outputBlob || !job.outputFilename) return;
    triggerValidatedDownload(job.outputBlob, job.outputFilename);
  };

  const handleDownloadAllZip = async () => {
    const completed = jobs.filter((j) => j.status === 'completed' && j.outputBlob && j.outputFilename);
    if (completed.length === 0) return;
    setIsZipping(true);
    try {
      const zip = new JSZip();
      for (const job of completed) {
        if (job.outputBlob && job.outputFilename) {
          zip.file(job.outputFilename, job.outputBlob);
        }
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerValidatedDownload(zipBlob, `lumamend_batch_${Date.now()}.zip`);
    } finally {
      setIsZipping(false);
    }
  };

  const handleLoadMixedSampleBatch = async () => {
    const img1 = await createSyntheticWatermarkedImageFile('flow-omni-sparkle-48');
    const img2 = await createSyntheticWatermarkedImageFile('flow-veo-wordmark');
    const files: File[] = [img1, img2];
    try {
      const vid = await createSyntheticWatermarkedVideoFile();
      files.push(vid);
    } catch {
      // Fallback to image-only sample if WebCodecs H.264 unavailable in browser
    }
    enqueueFiles(files);
  };

  const queuedCount = jobs.filter((j) => j.status === 'queued').length;
  const completedCount = jobs.filter((j) => j.status === 'completed').length;
  const failedCount = jobs.filter((j) => j.status === 'failed').length;
  const activeVideoJob = jobs.find(
    (j) => (j.status === 'processing' || j.status === 'paused') && j.mediaKind === 'video'
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            Batch Cleanup Queue
          </h1>
          <p className="text-sm text-[#9999AA]">
            Queue mixed Google Flow images and videos together, track per-item restoration, retry failures, and export all cleaned files in a single ZIP.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {failedCount > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={handleRetryFailed}>
              <RotateCcw className="h-3.5 w-3.5" />
              Retry Failed ({failedCount})
            </Button>
          )}
          {activeVideoJob && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handlePauseOrResumeActive}
            >
              {activeVideoJob.status === 'paused' ? (
                <>
                  <Play className="h-3.5 w-3.5 text-emerald-400" />
                  Resume Active
                </>
              ) : (
                <>
                  <Pause className="h-3.5 w-3.5 text-amber-400" />
                  Pause Active
                </>
              )}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={isQueueRunning || queuedCount === 0}
            onClick={handleStartQueue}
          >
            {isQueueRunning ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                Processing Queue...
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5" />
                Start Queue ({queuedCount})
              </>
            )}
          </Button>
          {completedCount > 0 && (
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={isZipping}
              onClick={handleDownloadAllZip}
              className="border-[#8B5CF6]/40 text-[#D8C7FF]"
            >
              {isZipping ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Archive className="h-3.5 w-3.5 text-[#8B5CF6]" />
              )}
              Download ZIP ({completedCount})
            </Button>
          )}
        </div>
      </div>

      <Dropzone
        accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm"
        multiple
        compact={jobs.length > 0}
        title="Drop multiple images and videos into the mixed batch queue"
        subtitle="Files are validated individually, cleaned in sequence to protect browser memory, and tagged with a _cleaned suffix."
        formatsLabel="PNG · JPG · JPEG · WEBP · MP4 · MOV · WEBM"
        onFilesSelected={enqueueFiles}
        extraAction={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleLoadMixedSampleBatch}
          >
            <Sparkles className="h-3.5 w-3.5 text-[#8B5CF6]" />
            Load Mixed Sample Batch
          </Button>
        }
      />

      {jobs.length > 0 && (
        <div className="space-y-3">
          {jobs.map((job) => (
            <Card key={job.id} className="overflow-hidden">
              <CardContent className="p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[#292938] bg-[#191924]">
                      {job.mediaKind === 'image' ? (
                        <FileImage className="h-5 w-5 text-[#8B5CF6]" />
                      ) : job.mediaKind === 'video' ? (
                        <FileVideo className="h-5 w-5 text-[#6D7CFF]" />
                      ) : (
                        <AlertCircle className="h-5 w-5 text-rose-400" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#F8F8FC]">
                        {job.file.name}
                      </p>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-[#9999AA]">
                        <span>{formatBytes(job.file.size)}</span>
                        {job.dimensionsLabel && <span>{job.dimensionsLabel}</span>}
                        {job.variantLabel && (
                          <span className="text-[#D8C7FF]">{job.variantLabel}</span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {job.status === 'completed' && (
                      <Badge variant="success">
                        <CheckCircle2 className="h-3 w-3" />
                        Cleaned
                      </Badge>
                    )}
                    {job.status === 'processing' && (
                      <Badge variant="blue">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        Processing
                      </Badge>
                    )}
                    {job.status === 'paused' && (
                      <Badge variant="warning">Paused</Badge>
                    )}
                    {job.status === 'queued' && (
                      <Badge variant="secondary">Queued</Badge>
                    )}
                    {(job.status === 'failed' || job.status === 'unsupported') && (
                      <Badge variant="danger">
                        {job.status === 'unsupported' ? 'Unsupported' : 'Failed'}
                      </Badge>
                    )}

                    {(job.imageReport || job.videoReport) && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          updateJob(job.id, { showInspection: !job.showInspection })
                        }
                      >
                        {job.showInspection ? 'Hide Report' : 'Inspect'}
                      </Button>
                    )}

                    {job.status === 'completed' && job.outputUrl && (
                      <Button
                        type="button"
                        variant="secondary"
                        size="sm"
                        onClick={() => handleDownloadOne(job)}
                      >
                        <Download className="h-3.5 w-3.5 text-emerald-400" />
                        {job.outputFilename}
                      </Button>
                    )}

                    {job.status === 'failed' && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          updateJob(job.id, {
                            status: 'queued',
                            progress: 0,
                            progressLabel: 'Queued for retry',
                            error: undefined,
                          })
                        }
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                      </Button>
                    )}

                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`Remove ${job.file.name}`}
                      onClick={() => handleRemoveJob(job.id)}
                    >
                      <Trash2 className="h-4 w-4 text-[#9999AA] hover:text-rose-300" />
                    </Button>
                  </div>
                </div>

                {(job.status === 'processing' ||
                  job.status === 'paused' ||
                  job.status === 'completed') && (
                  <div className="space-y-1.5">
                    <div className="flex justify-between font-mono text-[11px] text-[#9999AA]">
                      <span>{job.progressLabel}</span>
                      <span className="text-[#F8F8FC]">{job.progress}%</span>
                    </div>
                    <Progress value={job.progress} />
                  </div>
                )}

                {job.error && (
                  <div className="flex items-start gap-2 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200">
                    <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-rose-400" />
                    <span>{job.error}</span>
                  </div>
                )}

                {job.showInspection && (job.imageReport || job.videoReport) && (
                  <div className="pt-2">
                    <QualityInspectionPanel
                      imageReport={job.imageReport}
                      videoReport={job.videoReport}
                    />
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
