import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Info,
  Loader2,
  Pause,
  Play,
  RotateCcw,
  SkipBack,
  Sparkles,
  Square,
  Volume2,
  Wand2,
} from 'lucide-react';
import {
  buildVideoExportPlan,
  checkBrowserVideoCompatibility,
  inspectAndDetectVideo,
  processVideoFile,
  type ProcessedVideoResult,
  type VideoExportPlan,
  type VideoJobController,
  type VideoProcessingProgress,
  type VideoSourceMetadata,
} from '@/engine/videoPipeline';
import {
  reconstructFullImage,
  reconstructRoiBufferInPlace,
  resolveMaskAndRegion,
} from '@/engine/reverseAlpha';
import { reconstructHybridImage } from '@/engine/hybridPipeline';
import type {
  WatermarkCalibration,
  WatermarkDetectionResult,
} from '@/engine/types';
import type {
  LumaMendPreferences,
  RecentJobEntry,
  VideoQualityPreference,
} from '@/lib/storage';
import { createSyntheticWatermarkedVideoFile } from '@/lib/sampleGenerator';
import { formatBytes, formatDuration, triggerValidatedDownload } from '@/lib/utils';
import { Dropzone } from '@/components/studio/Dropzone';
import { BeforeAfterViewer } from '@/components/studio/BeforeAfterViewer';
import { CalibrationPanel } from '@/components/studio/CalibrationPanel';
import { QualityInspectionPanel } from '@/components/studio/QualityInspectionPanel';
import {
  WorkflowStateBanner,
  type StudioWorkflowState,
} from '@/components/studio/WorkflowStateBanner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface CapturedVideoFrameState {
  videoUrl: string;
  timeSec: number;
  beforeUrl: string;
  beforeRgba: Uint8ClampedArray;
  afterUrl: string | null;
  afterRgba: Uint8ClampedArray | null;
  calibration: WatermarkCalibration;
  resultUrl: string | null;
  refining: boolean;
}

function syncMediaElement(
  el: HTMLVideoElement | null,
  timeSec?: number,
  playbackRate?: number
): void {
  if (!el) return;
  if (typeof playbackRate === 'number' && el.playbackRate !== playbackRate) {
    el.playbackRate = playbackRate;
  }
  if (typeof timeSec === 'number' && Number.isFinite(timeSec)) {
    el.currentTime = timeSec;
  }
}

interface VideoCleanerViewProps {
  preferences: LumaMendPreferences;
  pendingFile: File | null;
  onConsumePendingFile: () => void;
  onJobCompleted: (entry: RecentJobEntry) => void;
}

export function VideoCleanerView({
  preferences,
  pendingFile,
  onConsumePendingFile,
  onJobCompleted,
}: VideoCleanerViewProps) {
  const browserCompat = React.useMemo(() => checkBrowserVideoCompatibility(), []);

  const [sourceFile, setSourceFile] = React.useState<File | null>(null);
  const [sourceVideoUrl, setSourceVideoUrl] = React.useState<string | null>(null);
  const [metadata, setMetadata] = React.useState<VideoSourceMetadata | null>(null);
  const [detection, setDetection] = React.useState<WatermarkDetectionResult | null>(null);
  const [exportPlan, setExportPlan] = React.useState<VideoExportPlan | null>(null);
  const [calibration, setCalibration] = React.useState<WatermarkCalibration | null>(null);
  const [trackDynamicCorner, setTrackDynamicCorner] = React.useState(false);

  const [workflowState, setWorkflowState] = React.useState<StudioWorkflowState>('IDLE');
  const [videoQualityMode, setVideoQualityMode] = React.useState<VideoQualityPreference>(
    preferences.videoQualityPreference
  );
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [isPaused, setIsPaused] = React.useState(false);
  const [progress, setProgress] = React.useState<VideoProcessingProgress | null>(null);
  const [processError, setProcessError] = React.useState<string | null>(null);
  const [result, setResult] = React.useState<ProcessedVideoResult | null>(null);
  const [defaultPreviewState, setDefaultPreviewState] = React.useState<{
    videoUrl: string;
    calibration: WatermarkCalibration;
    url: string | null;
    rgba: Uint8ClampedArray | null;
    refining: boolean;
  } | null>(null);
  const [inspectedFrame, setInspectedFrame] = React.useState<CapturedVideoFrameState | null>(null);
  const [inspectTimeSec, setInspectTimeSec] = React.useState(0);
  const [isPlayingFrames, setIsPlayingFrames] = React.useState(false);
  const [playbackSpeed, setPlaybackSpeed] = React.useState<0.5 | 1>(1);
  const [liveSplitPct, setLiveSplitPct] = React.useState(15);
  const [isDualPlaying, setIsDualPlaying] = React.useState(false);
  const [dualTimeSec, setDualTimeSec] = React.useState(0);

  const controllerRef = React.useRef<VideoJobController | null>(null);
  const sourceVideoUrlRef = React.useRef(sourceVideoUrl);
  const resultUrlRef = React.useRef(result?.url ?? null);
  const liveFrameAfterUrlRef = React.useRef<string | null>(null);
  const inspectedUrlsRef = React.useRef<{ before?: string; after?: string }>({});
  const probeSourceVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const probeResultVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const liveCompareCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const liveOrigWorkCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const liveCleanWorkCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const liveDraggingSplitRef = React.useRef(false);
  const captureSeqRef = React.useRef(0);
  const dualLeftVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const dualRightVideoRef = React.useRef<HTMLVideoElement | null>(null);
  const dualLiveCanvasRef = React.useRef<HTMLCanvasElement | null>(null);
  const isPlayingFramesRef = React.useRef(isPlayingFrames);
  const isDualPlayingRef = React.useRef(isDualPlaying);
  const liveSplitPctRef = React.useRef(liveSplitPct);

  React.useEffect(() => {
    sourceVideoUrlRef.current = sourceVideoUrl;
    resultUrlRef.current = result?.url ?? null;
    isPlayingFramesRef.current = isPlayingFrames;
    isDualPlayingRef.current = isDualPlaying;
    liveSplitPctRef.current = liveSplitPct;
  }, [sourceVideoUrl, result, isPlayingFrames, isDualPlaying, liveSplitPct]);

  React.useEffect(() => {
    return () => {
      controllerRef.current?.cancel();
      if (sourceVideoUrlRef.current) URL.revokeObjectURL(sourceVideoUrlRef.current);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
      if (liveFrameAfterUrlRef.current?.startsWith('blob:')) {
        URL.revokeObjectURL(liveFrameAfterUrlRef.current);
      }
      if (inspectedUrlsRef.current.before) URL.revokeObjectURL(inspectedUrlsRef.current.before);
      if (inspectedUrlsRef.current.after) URL.revokeObjectURL(inspectedUrlsRef.current.after);
    };
  }, []);

  const handleReset = () => {
    controllerRef.current?.cancel();
    probeSourceVideoRef.current?.pause();
    probeResultVideoRef.current?.pause();
    dualLeftVideoRef.current?.pause();
    dualRightVideoRef.current?.pause();
    if (sourceVideoUrlRef.current) URL.revokeObjectURL(sourceVideoUrlRef.current);
    if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    if (inspectedUrlsRef.current.before) URL.revokeObjectURL(inspectedUrlsRef.current.before);
    if (inspectedUrlsRef.current.after) URL.revokeObjectURL(inspectedUrlsRef.current.after);
    inspectedUrlsRef.current = {};
    setIsPlayingFrames(false);
    setIsDualPlaying(false);
    setInspectedFrame(null);
    setInspectTimeSec(0);
    setDualTimeSec(0);
    setSourceFile(null);
    setSourceVideoUrl(null);
    setMetadata(null);
    setDetection(null);
    setExportPlan(null);
    setCalibration(null);
    setProgress(null);
    setResult(null);
    setLoadError(null);
    setProcessError(null);
    setIsPaused(false);
    setWorkflowState('IDLE');
  };

  const loadVideoFile = React.useCallback(
    async (file: File) => {
      controllerRef.current?.cancel();
      probeSourceVideoRef.current?.pause();
      probeResultVideoRef.current?.pause();
      dualLeftVideoRef.current?.pause();
      dualRightVideoRef.current?.pause();
      if (sourceVideoUrlRef.current) URL.revokeObjectURL(sourceVideoUrlRef.current);
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
      if (inspectedUrlsRef.current.before) URL.revokeObjectURL(inspectedUrlsRef.current.before);
      if (inspectedUrlsRef.current.after) URL.revokeObjectURL(inspectedUrlsRef.current.after);
      inspectedUrlsRef.current = {};

      setIsPlayingFrames(false);
      setIsDualPlaying(false);
      setInspectedFrame(null);
      setInspectTimeSec(0);
      setDualTimeSec(0);
      setLoadError(null);
      setProcessError(null);
      setResult(null);
      setProgress(null);
      setMetadata(null);
      setDetection(null);
      setExportPlan(null);
      setWorkflowState('VALIDATING');

      const objUrl = URL.createObjectURL(file);
      setSourceFile(file);
      setSourceVideoUrl(objUrl);

      try {
        const { metadata: meta, detection: det } = await inspectAndDetectVideo(
          file,
          preferences.defaultVariant
        );
        const plan = await buildVideoExportPlan(
          meta,
          videoQualityMode,
          preferences.videoContainerPreference,
          preferences.preserveAudioPassthrough
        );
        const detectedCorner = det.candidates[0]?.corner ?? 'bottom-right';
        setMetadata(meta);
        setInspectTimeSec(meta.previewTimestamp);
        setDetection(det);
        setExportPlan(plan);
        setTrackDynamicCorner(
          det.selectedVariant === 'flow-veo-wordmark' ||
            det.selectedVariant === 'gemini-video-sparkle'
        );
        setCalibration({
          variantId: preferences.defaultVariant,
          anchor: detectedCorner,
          offsetX: 0,
          offsetY: 0,
          scale: det.scale,
          alphaGain: det.recommendedAlphaGain,
          maxAlphaClamp: 0.95,
          edgeDeringing: preferences.defaultEdgeDeringing,
          blendingSpace: preferences.defaultBlendingSpace,
          reconstructionQuality: preferences.defaultReconstructionQuality,
          edgeRemoval: preferences.defaultEdgeRemoval,
          textureMatching: preferences.defaultTextureMatching,
          maskExpansion: preferences.defaultMaskExpansion,
          backgroundType: preferences.defaultBackgroundType,
          showMaskOverlay: det.status !== 'detected-validated',
        });
        setWorkflowState('FILE UPLOADED');
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to inspect video file.'
        );
        setWorkflowState('ERROR');
      }
    },
    [preferences, videoQualityMode]
  );

  React.useEffect(() => {
    if (pendingFile) {
      const f = pendingFile;
      onConsumePendingFile();
      const t = window.setTimeout(() => void loadVideoFile(f), 0);
      return () => window.clearTimeout(t);
    }
  }, [pendingFile, onConsumePendingFile, loadVideoFile]);

  // Non-blocking Blob preview for sample frame calibration before final encode
  React.useEffect(() => {
    if (liveFrameAfterUrlRef.current?.startsWith('blob:')) {
      URL.revokeObjectURL(liveFrameAfterUrlRef.current);
      liveFrameAfterUrlRef.current = null;
    }

    if (!sourceVideoUrl || !metadata || !detection || !calibration || result) {
      return;
    }

    let canceled = false;
    const renderPreviewRgba = (rgba: Uint8ClampedArray, refining: boolean) => {
      if (!canceled) {
        setDefaultPreviewState((prev) => ({
          videoUrl: sourceVideoUrl,
          calibration,
          url: prev?.videoUrl === sourceVideoUrl && prev.calibration === calibration ? prev.url : null,
          rgba,
          refining,
        }));
      }
      const canvas = document.createElement('canvas');
      canvas.width = metadata.width;
      canvas.height = metadata.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(rgba), metadata.width, metadata.height),
        0,
        0
      );
      canvas.toBlob(
        (blob) => {
          if (canceled || !blob || blob.size === 0) return;
          if (liveFrameAfterUrlRef.current?.startsWith('blob:')) {
            URL.revokeObjectURL(liveFrameAfterUrlRef.current);
          }
          const objUrl = URL.createObjectURL(blob);
          liveFrameAfterUrlRef.current = objUrl;
          setDefaultPreviewState((prev) => ({
            videoUrl: sourceVideoUrl,
            calibration,
            url: objUrl,
            rgba: prev?.videoUrl === sourceVideoUrl && prev.calibration === calibration ? prev.rgba : rgba,
            refining: prev?.videoUrl === sourceVideoUrl && prev.calibration === calibration ? prev.refining : refining,
          }));
        },
        'image/png'
      );
    };

    const timer = window.setTimeout(() => {
      try {
        const rec = reconstructFullImage(
          metadata.previewFrameRgba,
          metadata.width,
          metadata.height,
          calibration,
          detection
        );
        const qMode = calibration.reconstructionQuality ?? 'high';
        const poorReverse =
          !rec.metrics.validatedRecovery || rec.metrics.residualReductionPercent < 74;
        const needsNeural =
          qMode !== 'standard' &&
          (detection.detectionMode === 'bipolar-outline' ||
            poorReverse ||
            (qMode === 'maximum' && rec.metrics.residualReductionPercent < 93));

        renderPreviewRgba(rec.outputRgba, needsNeural);

        if (needsNeural) {
          void reconstructHybridImage(
            metadata.previewFrameRgba,
            metadata.width,
            metadata.height,
            calibration,
            detection
          )
            .then((hyb) => {
              if (!canceled) renderPreviewRgba(hyb.outputRgba, false);
            })
            .catch(() => {
              if (!canceled) {
                setDefaultPreviewState((prev) => (prev ? { ...prev, refining: false } : prev));
              }
            });
        }
      } catch {
        if (!canceled) setDefaultPreviewState(null);
      }
    }, 65);

    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [sourceVideoUrl, metadata, detection, calibration, result]);

  // Fast real-time ROI frame cleaner for playing all video frames smoothly in-browser
  const renderCleanedCanvasFrame = React.useCallback(
    (
      srcVideo: HTMLVideoElement,
      outCleanCanvas: HTMLCanvasElement,
      outOrigCanvas: HTMLCanvasElement,
      meta: VideoSourceMetadata,
      cal: WatermarkCalibration,
      det: WatermarkDetectionResult,
      exportedVideo?: HTMLVideoElement | null
    ) => {
      const w = meta.width;
      const h = meta.height;
      if (outOrigCanvas.width !== w) outOrigCanvas.width = w;
      if (outOrigCanvas.height !== h) outOrigCanvas.height = h;
      if (outCleanCanvas.width !== w) outCleanCanvas.width = w;
      if (outCleanCanvas.height !== h) outCleanCanvas.height = h;

      const origCtx = outOrigCanvas.getContext('2d', { willReadFrequently: true });
      const cleanCtx = outCleanCanvas.getContext('2d', { willReadFrequently: true });
      if (!origCtx || !cleanCtx) return;

      origCtx.drawImage(srcVideo, 0, 0, w, h);

      if (exportedVideo && exportedVideo.readyState >= 2) {
        cleanCtx.drawImage(exportedVideo, 0, 0, w, h);
        return;
      }

      cleanCtx.drawImage(outOrigCanvas, 0, 0, w, h);
      const { region, mask } = resolveMaskAndRegion(w, h, cal, det);
      if (det.detectionMode === 'bipolar-outline') {
        const pad = 16;
        const px = Math.max(0, region.x - pad);
        const py = Math.max(0, region.y - pad);
        const pw = Math.min(w - px, region.width + pad * 2);
        const ph = Math.min(h - py, region.height + pad * 2);
        const patch = origCtx.getImageData(px, py, pw, ph);
        const shiftedDet: WatermarkDetectionResult = {
          ...det,
          region: { ...region, x: region.x - px, y: region.y - py },
          fittedShape: det.fittedShape
            ? { ...det.fittedShape, cx: det.fittedShape.cx - px, cy: det.fittedShape.cy - py }
            : undefined,
        };
        const rec = reconstructFullImage(
          new Uint8ClampedArray(patch.data),
          pw,
          ph,
          cal,
          shiftedDet
        );
        cleanCtx.putImageData(new ImageData(new Uint8ClampedArray(rec.outputRgba), pw, ph), px, py);
      } else {
        const patch = origCtx.getImageData(region.x, region.y, region.width, region.height);
        const buf = new Uint8ClampedArray(patch.data);
        reconstructRoiBufferInPlace(
          buf,
          region.width,
          region.height,
          mask,
          cal.alphaGain,
          cal.maxAlphaClamp,
          cal.blendingSpace,
          cal.edgeDeringing
        );
        cleanCtx.putImageData(new ImageData(buf, region.width, region.height), region.x, region.y);
      }
    },
    []
  );

  // Capture & reconstruct any arbitrary video timestamp for high-zoom before/after inspection
  const captureFrameAt = React.useCallback(
    async (targetSec: number) => {
      if (!sourceVideoUrl || !metadata || !detection || !calibration) return;
      const vid = probeSourceVideoRef.current;
      if (!vid) return;

      const clampedSec = Math.max(0, Math.min(Math.max(0, metadata.durationSeconds - 0.005), targetSec));
      setInspectTimeSec(clampedSec);
      const seq = ++captureSeqRef.current;

      const seekEl = (el: HTMLVideoElement, t: number) =>
        new Promise<void>((resolve) => {
          if (el.readyState >= 2 && Math.abs(el.currentTime - t) < 0.002) {
            resolve();
            return;
          }
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            el.removeEventListener('seeked', finish);
            resolve();
          };
          el.addEventListener('seeked', finish, { once: true });
          el.currentTime = t;
          window.setTimeout(finish, 900);
        });

      const ensureLoaded = (el: HTMLVideoElement) =>
        el.readyState >= 2
          ? Promise.resolve()
          : new Promise<void>((resolve) => {
              const onReady = () => {
                el.removeEventListener('loadeddata', onReady);
                resolve();
              };
              el.addEventListener('loadeddata', onReady, { once: true });
              window.setTimeout(onReady, 1500);
            });

      await ensureLoaded(vid);
      if (seq !== captureSeqRef.current) return;
      await seekEl(vid, clampedSec);
      if (seq !== captureSeqRef.current) return;

      const w = metadata.width;
      const h = metadata.height;
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, w, h);
      const beforeRgba = new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);
      const beforeBlob = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
      if (!beforeBlob || seq !== captureSeqRef.current) return;
      const beforeUrl = URL.createObjectURL(beforeBlob);

      let afterRgba: Uint8ClampedArray | null;
      let afterUrl: string | null = null;
      let needsAsyncHybrid = false;

      const expVid = probeResultVideoRef.current;
      if (result && expVid) {
        await ensureLoaded(expVid);
        if (seq !== captureSeqRef.current) {
          URL.revokeObjectURL(beforeUrl);
          return;
        }
        await seekEl(expVid, clampedSec);
        if (seq !== captureSeqRef.current) {
          URL.revokeObjectURL(beforeUrl);
          return;
        }
        ctx.drawImage(expVid, 0, 0, w, h);
        afterRgba = new Uint8ClampedArray(ctx.getImageData(0, 0, w, h).data);
        const ab = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        if (ab) afterUrl = URL.createObjectURL(ab);
      } else {
        const rec = reconstructFullImage(beforeRgba, w, h, calibration, detection);
        afterRgba = rec.outputRgba;
        ctx.putImageData(new ImageData(new Uint8ClampedArray(rec.outputRgba), w, h), 0, 0);
        const ab = await new Promise<Blob | null>((r) => c.toBlob(r, 'image/png'));
        if (ab) afterUrl = URL.createObjectURL(ab);

        const qMode = calibration.reconstructionQuality ?? 'high';
        const poorRev = !rec.metrics.validatedRecovery || rec.metrics.residualReductionPercent < 74;
        needsAsyncHybrid =
          qMode !== 'standard' &&
          (detection.detectionMode === 'bipolar-outline' ||
            poorRev ||
            (qMode === 'maximum' && rec.metrics.residualReductionPercent < 93));
      }

      if (seq !== captureSeqRef.current) {
        URL.revokeObjectURL(beforeUrl);
        if (afterUrl) URL.revokeObjectURL(afterUrl);
        return;
      }

      if (inspectedUrlsRef.current.before) URL.revokeObjectURL(inspectedUrlsRef.current.before);
      if (inspectedUrlsRef.current.after) URL.revokeObjectURL(inspectedUrlsRef.current.after);
      inspectedUrlsRef.current = { before: beforeUrl, after: afterUrl ?? undefined };

      setInspectedFrame({
        videoUrl: sourceVideoUrl,
        timeSec: clampedSec,
        beforeUrl,
        beforeRgba,
        afterUrl,
        afterRgba,
        calibration,
        resultUrl: result?.url ?? null,
        refining: needsAsyncHybrid,
      });

      if (needsAsyncHybrid && !result) {
        void reconstructHybridImage(beforeRgba, w, h, calibration, detection)
          .then(async (hyb) => {
            if (seq !== captureSeqRef.current) return;
            const c2 = document.createElement('canvas');
            c2.width = w;
            c2.height = h;
            const x2 = c2.getContext('2d');
            if (!x2) return;
            x2.putImageData(new ImageData(new Uint8ClampedArray(hyb.outputRgba), w, h), 0, 0);
            const hb = await new Promise<Blob | null>((r) => c2.toBlob(r, 'image/png'));
            if (!hb || seq !== captureSeqRef.current) return;
            const nextAfterUrl = URL.createObjectURL(hb);
            if (inspectedUrlsRef.current.after) URL.revokeObjectURL(inspectedUrlsRef.current.after);
            inspectedUrlsRef.current.after = nextAfterUrl;
            setInspectedFrame((prev) =>
              prev && prev.videoUrl === sourceVideoUrl
                ? { ...prev, afterUrl: nextAfterUrl, afterRgba: hyb.outputRgba, refining: false }
                : prev
            );
          })
          .catch(() => {
            setInspectedFrame((prev) => (prev ? { ...prev, refining: false } : prev));
          });
      }
    },
    [sourceVideoUrl, metadata, detection, calibration, result]
  );

  // Continuous synchronized playback across all frames inside Frame Before / After Comparison
  React.useEffect(() => {
    if (!isPlayingFrames || !metadata || !calibration || !detection) return;
    const srcVid = probeSourceVideoRef.current;
    if (!srcVid) return;

    const expVid = result ? probeResultVideoRef.current : null;
    const startSec =
      srcVid.currentTime >= Math.max(0, metadata.durationSeconds - 0.05) ? 0 : srcVid.currentTime;
    syncMediaElement(srcVid, startSec, playbackSpeed);
    syncMediaElement(expVid, startSec, playbackSpeed);

    let rafId = 0;
    const tick = () => {
      if (!isPlayingFramesRef.current) return;
      const dispCanvas = liveCompareCanvasRef.current;
      if (dispCanvas && srcVid.readyState >= 2) {
        if (!liveOrigWorkCanvasRef.current) {
          liveOrigWorkCanvasRef.current = document.createElement('canvas');
        }
        if (!liveCleanWorkCanvasRef.current) {
          liveCleanWorkCanvasRef.current = document.createElement('canvas');
        }
        if (expVid && expVid.readyState >= 2 && Math.abs(expVid.currentTime - srcVid.currentTime) > 0.08) {
          syncMediaElement(expVid, srcVid.currentTime);
        }
        renderCleanedCanvasFrame(
          srcVid,
          liveCleanWorkCanvasRef.current,
          liveOrigWorkCanvasRef.current,
          metadata,
          calibration,
          detection,
          expVid
        );
        if (dispCanvas.width !== metadata.width) dispCanvas.width = metadata.width;
        if (dispCanvas.height !== metadata.height) dispCanvas.height = metadata.height;
        const dCtx = dispCanvas.getContext('2d');
        if (dCtx) {
          const splitPx = Math.round((liveSplitPctRef.current / 100) * metadata.width);
          dCtx.drawImage(liveCleanWorkCanvasRef.current, 0, 0);
          if (splitPx > 0) {
            dCtx.drawImage(
              liveOrigWorkCanvasRef.current,
              0,
              0,
              splitPx,
              metadata.height,
              0,
              0,
              splitPx,
              metadata.height
            );
          }
          // Crisp split divider line on canvas
          dCtx.fillStyle = '#8B5CF6';
          dCtx.fillRect(Math.max(0, splitPx - 1), 0, 2, metadata.height);
        }
        setInspectTimeSec(srcVid.currentTime);
      }
      if (srcVid.ended) {
        setIsPlayingFrames(false);
        void captureFrameAt(srcVid.currentTime);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    void srcVid.play().catch(() => {
      setIsPlayingFrames(false);
    });
    if (expVid) {
      void expVid.play().catch(() => {});
    }
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      srcVid.pause();
      expVid?.pause();
    };
  }, [
    isPlayingFrames,
    metadata,
    calibration,
    detection,
    result,
    playbackSpeed,
    renderCleanedCanvasFrame,
    captureFrameAt,
  ]);

  // Synchronized Dual Playback loop for Video Player Preview tab (including live pre-export canvas)
  React.useEffect(() => {
    if (!isDualPlaying || !metadata || !calibration || !detection) return;
    const leftVid = dualLeftVideoRef.current;
    if (!leftVid) return;
    const rightVid = result ? dualRightVideoRef.current : null;

    const leftStart =
      leftVid.currentTime >= Math.max(0, metadata.durationSeconds - 0.05) ? 0 : leftVid.currentTime;
    syncMediaElement(leftVid, leftStart);
    syncMediaElement(rightVid, leftStart);

    let rafId = 0;
    const tick = () => {
      if (!isDualPlayingRef.current) return;
      setDualTimeSec(leftVid.currentTime);
      if (rightVid && Math.abs(rightVid.currentTime - leftVid.currentTime) > 0.08) {
        syncMediaElement(rightVid, leftVid.currentTime);
      }
      if (!result && dualLiveCanvasRef.current && leftVid.readyState >= 2) {
        if (!liveOrigWorkCanvasRef.current) {
          liveOrigWorkCanvasRef.current = document.createElement('canvas');
        }
        renderCleanedCanvasFrame(
          leftVid,
          dualLiveCanvasRef.current,
          liveOrigWorkCanvasRef.current,
          metadata,
          calibration,
          detection,
          null
        );
      }
      if (leftVid.ended) {
        setIsDualPlaying(false);
        return;
      }
      rafId = requestAnimationFrame(tick);
    };

    void leftVid.play().catch(() => setIsDualPlaying(false));
    if (rightVid) {
      void rightVid.play().catch(() => {});
    }
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      leftVid.pause();
      rightVid?.pause();
    };
  }, [isDualPlaying, metadata, calibration, detection, result, renderCleanedCanvasFrame]);

  const activeInspected =
    metadata &&
    sourceVideoUrl &&
    calibration &&
    inspectedFrame &&
    inspectedFrame.videoUrl === sourceVideoUrl &&
    inspectedFrame.calibration === calibration &&
    inspectedFrame.resultUrl === (result?.url ?? null)
      ? inspectedFrame
      : null;

  const activeDefaultPreview =
    sourceVideoUrl &&
    calibration &&
    defaultPreviewState?.videoUrl === sourceVideoUrl &&
    defaultPreviewState.calibration === calibration
      ? defaultPreviewState
      : null;

  const displayedBeforeFrameUrl = metadata
    ? (activeInspected?.beforeUrl ?? metadata.previewImageUrl)
    : '';
  const displayedBeforeFrameRgba = metadata
    ? (activeInspected?.beforeRgba ?? metadata.previewFrameRgba)
    : undefined;
  const displayedAfterFrameUrl = metadata
    ? (activeInspected?.afterUrl ?? result?.afterPreviewImageUrl ?? activeDefaultPreview?.url ?? null)
    : null;
  const displayedAfterFrameRgba = activeInspected?.afterRgba ?? activeDefaultPreview?.rgba ?? null;
  const isRefiningFramePreview = Boolean(
    activeInspected?.refining || (!result && activeDefaultPreview?.refining)
  );
  const currentFrameIndex = metadata
    ? Math.min(
        Math.max(1, metadata.estimatedTotalFrames),
        Math.max(1, Math.round(inspectTimeSec * metadata.fps) + 1)
      )
    : 1;

  const handleStartProcessing = async () => {
    if (!sourceFile || !metadata || !exportPlan || !calibration || !detection) return;
    if (result?.url) URL.revokeObjectURL(result.url);

    setResult(null);
    setProcessError(null);
    setWorkflowState('PROCESSING');
    setIsPaused(false);
    setProgress({
      progress: 0,
      processedFrames: 0,
      estimatedTotalFrames: metadata.estimatedTotalFrames,
      remainingFrames: metadata.estimatedTotalFrames,
      processedSeconds: 0,
      totalSeconds: metadata.durationSeconds,
      processingFps: 0,
      etaSeconds: null,
      activeRegion: detection.region,
    });

    try {
      const out = await processVideoFile(
        sourceFile,
        metadata,
        exportPlan,
        calibration,
        detection,
        {
          trackDynamicCorner,
          onProgress: (p) => setProgress(p),
          onPhase: (phase) => {
            if (phase === 'finalizing') setWorkflowState('FINALIZING');
          },
          onControllerReady: (ctrl) => {
            controllerRef.current = ctrl;
          },
        }
      );

      if (!out.blob || out.blob.size === 0 || !out.comparison.outputVideoDecodable) {
        throw new Error('Export validation failed: MP4 output is incomplete or undecodable.');
      }

      setResult(out);
      setWorkflowState('READY TO DOWNLOAD');
      onJobCompleted({
        id: `${sourceFile.name}-${Date.now()}`,
        filename: sourceFile.name,
        outputFilename: out.comparison.outputFilename,
        mediaKind: 'video',
        dimensions: `${out.comparison.outputWidth}×${out.comparison.outputHeight}`,
        variantName: detection.selectedVariantName,
        qualityStatus: out.comparison.losslessStatusLabel,
        processedAt: Date.now(),
        sizeBytes: out.comparison.outputSizeBytes,
      });
    } catch (err) {
      setProcessError(
        err instanceof Error ? err.message : 'Video reconstruction failed.'
      );
      setWorkflowState('ERROR');
    } finally {
      setIsPaused(false);
      controllerRef.current = null;
    }
  };

  const handleLoadSampleVideo = async () => {
    setWorkflowState('VALIDATING');
    setLoadError(null);
    try {
      const sampleFile = await createSyntheticWatermarkedVideoFile();
      await loadVideoFile(sampleFile);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Could not synthesize test video (WebCodecs H.264 encoder required).'
      );
      setWorkflowState('ERROR');
    }
  };

  const handleDownloadResult = () => {
    if (!result || workflowState !== 'READY TO DOWNLOAD') return;
    triggerValidatedDownload(result.blob, result.comparison.outputFilename);
  };

  const isBusy =
    workflowState === 'VALIDATING' ||
    workflowState === 'PROCESSING' ||
    workflowState === 'FINALIZING';

  const workflowDetail = metadata
    ? `${metadata.filename} · ${metadata.width}×${metadata.height} @ ${metadata.fps} fps (${metadata.estimatedTotalFrames} frames)`
    : loadError ?? processError ?? 'Upload an MP4, MOV, or WebM video to start frame inspection.';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
              Video Cleaner
            </h1>
            <Badge variant="blue">Priority Engine · WebCodecs Worker</Badge>
          </div>
          <p className="mt-0.5 text-sm text-[#9999AA]">
            Frame-by-frame reverse-alpha cleanup for Google Flow Omni &amp; Veo clips with original dimensions, frame rate, duration, timestamps, and direct audio stream copy.
          </p>
        </div>

        {sourceFile && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleReset}
            disabled={workflowState === 'FINALIZING'}
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Reset Studio
          </Button>
        )}
      </div>

      {!browserCompat.supported && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/40 bg-rose-500/12 p-4 text-xs text-rose-200">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <div className="space-y-1">
            <p className="font-semibold text-rose-100">
              Browser WebCodecs Video Pipeline Unsupported
            </p>
            {browserCompat.reasons.map((r, i) => (
              <p key={i}>{r}</p>
            ))}
          </div>
        </div>
      )}

      <WorkflowStateBanner state={workflowState} detail={workflowDetail} />

      <Dropzone
        accept="video/mp4,video/quicktime,video/webm,.mp4,.mov,.webm"
        multiple={false}
        compact={Boolean(sourceFile)}
        modeIcon="video"
        title={
          sourceFile
            ? 'Replace video clip'
            : 'Drop a Google Flow Omni or Veo video here'
        }
        subtitle="Supports MP4, MOV, and WebM decoded locally via browser WebCodecs. No server upload."
        formatsLabel="MP4 · MOV · WEBM"
        error={loadError}
        onFilesSelected={(files) => {
          if (files[0]) void loadVideoFile(files[0]);
        }}
        extraAction={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleLoadSampleVideo}
            disabled={isBusy || !browserCompat.supported}
          >
            <Sparkles className="h-3.5 w-3.5 text-[#6D7CFF]" />
            Try Synthetic Test Video (with Audio)
          </Button>
        }
      />

      {workflowState === 'VALIDATING' && (
        <Card>
          <CardContent className="flex items-center gap-3 p-6 text-sm text-[#9999AA]">
            <Loader2 className="h-5 w-5 animate-spin text-[#6D7CFF]" />
            <span>
              Demuxing video container, verifying WebCodecs decoder/encoder support, and sampling frames for multi-frame watermark detection...
            </span>
          </CardContent>
        </Card>
      )}

      {metadata && detection && exportPlan && calibration && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.45fr)_400px] min-w-0">
          <div className="space-y-6 min-w-0">
            <Card>
              <CardHeader className="pb-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2 text-sm">
                    <Film className="h-4 w-4 text-[#6D7CFF]" />
                    Source Stream Telemetry — {metadata.filename}
                  </CardTitle>
                  <Badge variant="secondary" className="font-mono text-[11px]">
                    {metadata.containerName} · {formatBytes(metadata.fileSizeBytes)}
                  </Badge>
                </div>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
                    <span className="text-[11px] text-[#9999AA]">Dimensions</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#F8F8FC]">
                      {metadata.width} × {metadata.height}
                    </p>
                    <p className="font-mono text-[10px] text-[#9999AA]">
                      AR {metadata.aspectRatioLabel}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
                    <span className="text-[11px] text-[#9999AA]">Frame Rate &amp; Frames</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#F8F8FC]">
                      {metadata.fps} fps
                    </p>
                    <p className="font-mono text-[10px] text-[#9999AA]">
                      {metadata.estimatedTotalFrames.toLocaleString()} frames ·{' '}
                      {formatDuration(metadata.durationSeconds)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
                    <span className="text-[11px] text-[#9999AA]">Codec &amp; Bitrate</span>
                    <p className="mt-0.5 font-mono text-sm font-semibold text-[#F8F8FC]">
                      {(metadata.videoCodec || 'Unknown').toUpperCase()}
                    </p>
                    <p className="font-mono text-[10px] text-[#9999AA]">
                      {(metadata.videoBitrateBps / 1_000_000).toFixed(2)} Mbps ·{' '}
                      {metadata.colorSpace.label}
                    </p>
                  </div>
                  <div className="rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
                    <span className="text-[11px] text-[#9999AA]">Audio Stream</span>
                    <p className="mt-0.5 flex items-center gap-1 font-mono text-sm font-semibold text-[#F8F8FC]">
                      <Volume2 className="h-3.5 w-3.5 text-[#8B5CF6]" />
                      {metadata.hasAudio
                        ? (metadata.audioCodec || 'Audio').toUpperCase()
                        : 'None'}
                    </p>
                    <p className="font-mono text-[10px] text-[#9999AA]">
                      {metadata.hasAudio
                        ? `${metadata.audioChannels || 2}ch · ${
                            metadata.audioSampleRate
                              ? `${Math.round(metadata.audioSampleRate / 1000)} kHz`
                              : ''
                          }`
                        : 'Silent track'}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>

            {/* Offscreen synchronized decoder elements for all-frame checking */}
            {sourceVideoUrl && (
              <video
                ref={probeSourceVideoRef}
                src={sourceVideoUrl}
                muted
                playsInline
                preload="auto"
                className="hidden"
              />
            )}
            {result?.url && (
              <video
                ref={probeResultVideoRef}
                src={result.url}
                muted
                playsInline
                preload="auto"
                className="hidden"
              />
            )}

            <Tabs
              defaultValue="frame-compare"
              onValueChange={() => {
                setIsPlayingFrames(false);
                setIsDualPlaying(false);
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <TabsList>
                  <TabsTrigger value="frame-compare">
                    Frame Before / After Comparison
                  </TabsTrigger>
                  <TabsTrigger value="video-playback">
                    Video Player Preview
                  </TabsTrigger>
                </TabsList>
                <span className="font-mono text-[11px] text-[#9999AA]">
                  Frame {currentFrameIndex} / {metadata.estimatedTotalFrames} ·{' '}
                  {inspectTimeSec.toFixed(2)}s / {metadata.durationSeconds.toFixed(2)}s
                </span>
              </div>

              <TabsContent value="frame-compare" className="space-y-3">
                {isPlayingFrames ? (
                  <div className="flex flex-col rounded-2xl border border-[#292938] bg-[#12121A] overflow-hidden">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#292938] bg-[#14141e] px-4 py-2 text-xs">
                      <span className="font-medium text-[#D8C7FF]">
                        Live All-Frames Playback · {result ? 'Exported MP4' : 'Real-Time Preview'} ({playbackSpeed}×)
                      </span>
                      <div className="flex items-center gap-2 text-[#9999AA]">
                        <span>Split:</span>
                        <input
                          type="range"
                          aria-label="Live video split position"
                          min={0}
                          max={100}
                          value={Math.round(liveSplitPct)}
                          onChange={(e) => setLiveSplitPct(Number(e.target.value))}
                          className="h-1.5 w-24 accent-[#8B5CF6] cursor-pointer"
                        />
                        <span className="w-8 text-right font-mono text-[#F8F8FC]">
                          {Math.round(liveSplitPct)}%
                        </span>
                      </div>
                    </div>
                    <div className="checkerboard-bg relative flex max-h-[540px] min-h-[300px] w-full items-center justify-center overflow-auto p-4">
                      <div
                        className="relative cursor-ew-resize overflow-hidden rounded-xl border border-[#292938] bg-black shadow-2xl"
                        style={{
                          maxWidth: '100%',
                          aspectRatio: `${metadata.width} / ${metadata.height}`,
                          width:
                            metadata.width < metadata.height
                              ? `min(100%, ${Math.max(220, Math.round((500 * metadata.width) / Math.max(1, metadata.height)))}px)`
                              : 'min(100%, 820px)',
                        }}
                        onPointerDown={(e) => {
                          liveDraggingSplitRef.current = true;
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width > 0) {
                            setLiveSplitPct(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)));
                          }
                        }}
                        onPointerMove={(e) => {
                          if (!liveDraggingSplitRef.current) return;
                          const rect = e.currentTarget.getBoundingClientRect();
                          if (rect.width > 0) {
                            setLiveSplitPct(Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)));
                          }
                        }}
                        onPointerUp={() => {
                          liveDraggingSplitRef.current = false;
                        }}
                        onPointerCancel={() => {
                          liveDraggingSplitRef.current = false;
                        }}
                      >
                        <canvas ref={liveCompareCanvasRef} className="block h-full w-full" />
                        <div className="pointer-events-none absolute left-3 top-3 rounded-md border border-[#292938] bg-[#09090D]/80 px-2 py-1 text-[11px] font-medium text-[#F8F8FC] backdrop-blur">
                          Original Frame
                        </div>
                        <div className="pointer-events-none absolute right-3 top-3 rounded-md border border-[#8B5CF6]/40 bg-[#09090D]/80 px-2 py-1 text-[11px] font-medium text-[#D8C7FF] backdrop-blur">
                          {result ? 'Cleaned Output' : 'Live Cleaned Playback'}
                        </div>
                      </div>
                    </div>
                  </div>
                ) : (
                  <BeforeAfterViewer
                    beforeUrl={displayedBeforeFrameUrl}
                    afterUrl={displayedAfterFrameUrl}
                    width={metadata.width}
                    height={metadata.height}
                    roi={result?.appliedRegion ?? detection.region}
                    beforeLabel="Original Frame"
                    afterLabel={
                      result
                        ? 'Cleaned Encoded Frame'
                        : isRefiningFramePreview
                          ? 'Refining Frame via LaMa AI...'
                          : 'Live Frame Preview'
                    }
                  />
                )}

                {/* All-Frames Scrubber & Play/Step Controls */}
                <Card>
                  <CardContent className="p-3.5 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant={isPlayingFrames ? 'secondary' : 'default'}
                          onClick={() => {
                            if (isPlayingFrames) {
                              setIsPlayingFrames(false);
                              const curT = probeSourceVideoRef.current?.currentTime ?? inspectTimeSec;
                              void captureFrameAt(curT);
                            } else {
                              if (probeSourceVideoRef.current) {
                                probeSourceVideoRef.current.currentTime = inspectTimeSec;
                              }
                              setIsPlayingFrames(true);
                            }
                          }}
                          className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
                        >
                          {isPlayingFrames ? (
                            <>
                              <Pause className="h-3.5 w-3.5 text-amber-400" />
                              Pause &amp; Inspect Frame
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" />
                              Play All Frames
                            </>
                          )}
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isPlayingFrames}
                          onClick={() => void captureFrameAt(0)}
                          title="Jump to first frame"
                          className="min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 sm:h-8 px-2 text-xs"
                        >
                          <SkipBack className="h-3.5 w-3.5" />
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isPlayingFrames}
                          onClick={() => {
                            const step = 1 / Math.max(1, metadata.fps);
                            void captureFrameAt(Math.max(0, inspectTimeSec - step));
                          }}
                          className="min-h-[44px] sm:min-h-0 sm:h-8 px-2.5 text-xs"
                        >
                          <ChevronLeft className="h-3.5 w-3.5" />
                          -1 Frame
                        </Button>

                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isPlayingFrames}
                          onClick={() => {
                            const step = 1 / Math.max(1, metadata.fps);
                            void captureFrameAt(
                              Math.min(Math.max(0, metadata.durationSeconds - 0.01), inspectTimeSec + step)
                            );
                          }}
                          className="min-h-[44px] sm:min-h-0 sm:h-8 px-2.5 text-xs"
                        >
                          +1 Frame
                          <ChevronRight className="h-3.5 w-3.5" />
                        </Button>
                      </div>

                      <div className="flex items-center gap-1.5">
                        {([0.5, 1] as const).map((spd) => (
                          <button
                            key={spd}
                            type="button"
                            onClick={() => setPlaybackSpeed(spd)}
                            className={`min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 rounded-md border px-2.5 sm:px-2 py-1 font-mono text-[11px] cursor-pointer ${
                              playbackSpeed === spd
                                ? 'border-[#8B5CF6] bg-[#191924] text-[#F8F8FC]'
                                : 'border-[#292938] bg-[#0e0e15] text-[#9999AA]'
                            }`}
                          >
                            {spd}×
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <Slider
                        aria-label="Inspect any frame across full video timeline"
                        min={0}
                        max={Math.max(0.1, metadata.durationSeconds)}
                        step={1 / Math.max(1, metadata.fps)}
                        value={[Math.min(metadata.durationSeconds, inspectTimeSec)]}
                        onValueChange={([t]) => {
                          if (isPlayingFrames) {
                            setIsPlayingFrames(false);
                          }
                          void captureFrameAt(t);
                        }}
                      />
                      <div className="flex items-center justify-between font-mono text-[10px] text-[#9999AA]">
                        <span>0.00s (Frame 1)</span>
                        <span>
                          Checking Frame {currentFrameIndex} of {metadata.estimatedTotalFrames} ({inspectTimeSec.toFixed(2)}s)
                        </span>
                        <span>{metadata.durationSeconds.toFixed(2)}s</span>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="video-playback" className="space-y-3">
                <Card>
                  <CardContent className="flex flex-wrap items-center justify-between gap-3 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant={isDualPlaying ? 'secondary' : 'default'}
                        onClick={() => setIsDualPlaying((v) => !v)}
                        className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs"
                      >
                        {isDualPlaying ? (
                          <>
                            <Pause className="h-3.5 w-3.5 text-amber-400" />
                            Pause Synchronized Playback
                          </>
                        ) : (
                          <>
                            <Play className="h-3.5 w-3.5" />
                            Play Before &amp; After Together
                          </>
                        )}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setIsDualPlaying(false);
                          setDualTimeSec(0);
                          if (dualLeftVideoRef.current) dualLeftVideoRef.current.currentTime = 0;
                          if (dualRightVideoRef.current) dualRightVideoRef.current.currentTime = 0;
                        }}
                        className="min-h-[44px] sm:min-h-0 sm:h-8 px-2.5 text-xs"
                      >
                        <SkipBack className="h-3.5 w-3.5" />
                        Reset
                      </Button>
                    </div>
                    <div className="flex flex-1 items-center gap-2 min-w-[200px]">
                      <Slider
                        aria-label="Synchronized video scrubber"
                        min={0}
                        max={Math.max(0.1, metadata.durationSeconds)}
                        step={0.04}
                        value={[Math.min(metadata.durationSeconds, dualTimeSec)]}
                        onValueChange={([t]) => {
                          setDualTimeSec(t);
                          if (dualLeftVideoRef.current) dualLeftVideoRef.current.currentTime = t;
                          if (dualRightVideoRef.current) dualRightVideoRef.current.currentTime = t;
                        }}
                      />
                      <span className="shrink-0 font-mono text-[11px] text-[#9999AA]">
                        {dualTimeSec.toFixed(2)}s / {metadata.durationSeconds.toFixed(2)}s
                      </span>
                    </div>
                  </CardContent>
                </Card>

                <div className="grid gap-4 md:grid-cols-2">
                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-xs text-[#9999AA]">
                        Original Video
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {sourceVideoUrl && (
                        <video
                          ref={dualLeftVideoRef}
                          src={sourceVideoUrl}
                          controls
                          playsInline
                          className="w-full rounded-xl border border-[#292938] bg-black"
                        />
                      )}
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="pb-2">
                      <CardTitle className="text-xs text-[#D8C7FF]">
                        {result ? 'Cleaned Video Output' : 'Live Cleaned Video Preview'}
                      </CardTitle>
                    </CardHeader>
                    <CardContent>
                      {result ? (
                        <video
                          ref={dualRightVideoRef}
                          src={result.url}
                          controls
                          playsInline
                          className="w-full rounded-xl border border-[#8B5CF6]/45 bg-black"
                        />
                      ) : (
                        <div className="relative overflow-hidden rounded-xl border border-[#8B5CF6]/35 bg-black">
                          <canvas
                            ref={dualLiveCanvasRef}
                            width={metadata.width}
                            height={metadata.height}
                            className="block aspect-video w-full object-contain"
                          />
                          {!isDualPlaying && (
                            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#09090D]/75 p-4 text-center text-xs text-[#9999AA]">
                              <p className="text-[#D8C7FF] font-medium">
                                Press &quot;Play Before &amp; After Together&quot; to inspect all frames live before exporting
                              </p>
                              <p className="text-[11px]">
                                Or click &quot;Start Frame-by-Frame Cleanup&quot; to encode the full downloadable MP4
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </CardContent>
                  </Card>
                </div>
              </TabsContent>
            </Tabs>

            {result && (
              <QualityInspectionPanel videoReport={result.comparison} />
            )}
          </div>

          <div className="space-y-4">
            <CalibrationPanel
              mediaWidth={metadata.width}
              mediaHeight={metadata.height}
              sourceRgba={displayedBeforeFrameRgba ?? metadata.previewFrameRgba}
              detection={detection}
              calibration={calibration}
              previewAfterRgba={displayedAfterFrameRgba}
              isRefiningPreview={isRefiningFramePreview}
              onCalibrationChange={(nextCal) => {
                setCalibration(nextCal);
                if (result) {
                  URL.revokeObjectURL(result.url);
                  setResult(null);
                  setWorkflowState('FILE UPLOADED');
                }
              }}
              onReanalyze={() => {
                if (sourceFile) void loadVideoFile(sourceFile);
              }}
              extraControls={
                <div className="flex items-center justify-between gap-2 rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2 text-xs">
                  <div>
                    <p className="font-medium text-[#F8F8FC]">
                      Dynamic Corner Tracking
                    </p>
                    <p className="text-[11px] text-[#9999AA]">
                      Follows Veo marks if corner shifts across scenes
                    </p>
                  </div>
                  <Switch
                    checked={trackDynamicCorner}
                    onCheckedChange={setTrackDynamicCorner}
                  />
                </div>
              }
            />

            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Info className="h-4 w-4 text-[#6D7CFF]" />
                  Pre-Export Pipeline Plan
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-3 text-xs">
                <div className="space-y-1.5">
                  <span className="block font-medium text-[#9999AA]">
                    Export Quality Strategy
                  </span>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      disabled={workflowState === 'PROCESSING' || workflowState === 'FINALIZING'}
                      onClick={() => {
                        setVideoQualityMode('lossless-if-supported');
                        if (metadata) {
                          if (result) {
                            URL.revokeObjectURL(result.url);
                            setResult(null);
                            setWorkflowState('FILE UPLOADED');
                          }
                          void buildVideoExportPlan(
                            metadata,
                            'lossless-if-supported',
                            preferences.videoContainerPreference,
                            preferences.preserveAudioPassthrough
                          ).then(setExportPlan);
                        }
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer ${
                        videoQualityMode === 'lossless-if-supported'
                          ? 'border-[#8B5CF6] bg-[#191924] text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC]'
                      }`}
                    >
                      <span className="block font-semibold">Lossless (If Supported)</span>
                      <span className="block text-[10px] text-[#9999AA]">
                        VP9 / AV1 Q=0 when valid
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={workflowState === 'PROCESSING' || workflowState === 'FINALIZING'}
                      onClick={() => {
                        setVideoQualityMode('visually-lossless-high');
                        if (metadata) {
                          if (result) {
                            URL.revokeObjectURL(result.url);
                            setResult(null);
                            setWorkflowState('FILE UPLOADED');
                          }
                          void buildVideoExportPlan(
                            metadata,
                            'visually-lossless-high',
                            preferences.videoContainerPreference,
                            preferences.preserveAudioPassthrough
                          ).then(setExportPlan);
                        }
                      }}
                      className={`rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer ${
                        videoQualityMode !== 'lossless-if-supported'
                          ? 'border-[#8B5CF6] bg-[#191924] text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC]'
                      }`}
                    >
                      <span className="block font-semibold">High-Quality Master</span>
                      <span className="block text-[10px] text-emerald-300/90">
                        {exportPlan.targetVideoCodec.toUpperCase()} ≥1.4× bitrate
                      </span>
                    </button>
                  </div>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#9999AA]">Video Profile</span>
                  <span className="text-right font-mono text-[#F8F8FC]">
                    {exportPlan.encodingProfileLabel}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#9999AA]">Audio Handling</span>
                  <span
                    className={`text-right font-mono ${
                      exportPlan.audioWillCopy
                        ? 'text-emerald-300'
                        : 'text-amber-300'
                    }`}
                  >
                    {exportPlan.audioHandlingLabel}
                  </span>
                </div>
                <div className="flex justify-between gap-2">
                  <span className="text-[#9999AA]">Output Container</span>
                  <span className="font-mono uppercase text-[#F8F8FC]">
                    .{exportPlan.outputExtension}
                  </span>
                </div>

                {exportPlan.preExportNotices.length > 0 && (
                  <div className="space-y-1.5 pt-1">
                    {exportPlan.preExportNotices.map((notice, idx) => (
                      <div
                        key={idx}
                        className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-[11px] text-amber-200"
                      >
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                        <span>{notice}</span>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardContent className="p-4 space-y-3">
                {progress && (
                  <div className="space-y-2 rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[#F8F8FC]">
                        {isPaused
                          ? 'Paused'
                          : workflowState === 'FINALIZING'
                            ? 'Finalizing & Verifying MP4 Container...'
                            : workflowState === 'PROCESSING'
                              ? 'Reconstructing Video Frames...'
                              : workflowState === 'READY TO DOWNLOAD'
                                ? 'Export Verified Complete'
                                : 'Stopped'}
                      </span>
                      <span className="font-mono text-[#D8C7FF]">
                        {Math.round(
                          (workflowState === 'READY TO DOWNLOAD'
                            ? 1
                            : workflowState === 'FINALIZING'
                              ? 0.99
                              : progress.progress) * 100
                        )}
                        %
                      </span>
                    </div>

                    <Progress
                      value={
                        (workflowState === 'READY TO DOWNLOAD'
                          ? 1
                          : workflowState === 'FINALIZING'
                            ? 0.99
                            : progress.progress) * 100
                      }
                    />

                    <div className="grid grid-cols-2 gap-y-1 pt-1 font-mono text-[11px] text-[#9999AA]">
                      <span>
                        Frame:{' '}
                        <strong className="text-[#F8F8FC]">
                          {progress.processedFrames} /{' '}
                          {progress.estimatedTotalFrames}
                        </strong>
                      </span>
                      <span className="text-right">
                        Remaining:{' '}
                        <strong className="text-[#F8F8FC]">
                          {workflowState === 'READY TO DOWNLOAD'
                            ? 0
                            : progress.remainingFrames}{' '}
                          frames
                        </strong>
                      </span>
                      <span>
                        Speed:{' '}
                        <strong className="text-[#F8F8FC]">
                          {progress.processingFps} fps
                        </strong>
                      </span>
                      <span className="text-right">
                        ETA:{' '}
                        <strong className="text-[#F8F8FC]">
                          {workflowState === 'READY TO DOWNLOAD'
                            ? '0s'
                            : workflowState === 'FINALIZING'
                              ? 'Verifying...'
                              : progress.etaSeconds !== null
                                ? `${progress.etaSeconds}s`
                                : 'Measuring...'}
                        </strong>
                      </span>
                    </div>
                  </div>
                )}

                {processError && (
                  <div className="space-y-2 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                    <p>{processError}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={handleStartProcessing}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Retry Video Processing
                    </Button>
                  </div>
                )}

                {(() => {
                  const canProcessVideo =
                    detection.status === 'detected-validated' ||
                    Boolean(calibration.forceApply) ||
                    calibration.anchor === 'custom';
                  if (workflowState === 'PROCESSING' || workflowState === 'FINALIZING') {
                    return (
                      <div className="grid grid-cols-2 gap-2">
                        <Button
                          type="button"
                          variant="secondary"
                          disabled={workflowState === 'FINALIZING'}
                          onClick={() => {
                            if (!controllerRef.current) return;
                            if (isPaused) {
                              controllerRef.current.resume();
                              setIsPaused(false);
                            } else {
                              controllerRef.current.pause();
                              setIsPaused(true);
                            }
                          }}
                        >
                          {isPaused ? (
                            <>
                              <Play className="h-4 w-4 text-emerald-400" />
                              Resume
                            </>
                          ) : (
                            <>
                              <Pause className="h-4 w-4 text-amber-400" />
                              Pause
                            </>
                          )}
                        </Button>
                        <Button
                          type="button"
                          variant="destructive"
                          disabled={workflowState === 'FINALIZING'}
                          onClick={() => controllerRef.current?.cancel()}
                        >
                          <Square className="h-3.5 w-3.5" />
                          Cancel
                        </Button>
                      </div>
                    );
                  }
                  return (
                    <div className="space-y-2">
                      {!canProcessVideo && (
                        <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                          Low confidence or no visible mark validated. Enable <strong>Force Calibrated Apply</strong> or set <strong>Custom Position</strong> in Calibration before exporting.
                        </p>
                      )}
                      <Button
                        type="button"
                        size="lg"
                        className="w-full"
                        disabled={!browserCompat.supported || !canProcessVideo}
                        onClick={handleStartProcessing}
                      >
                        <Wand2 className="h-4 w-4" />
                        {result ? 'Re-Process Video' : 'Start Frame-by-Frame Cleanup'}
                      </Button>
                    </div>
                  );
                })()}

                {workflowState === 'READY TO DOWNLOAD' && result && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="lg"
                    className="w-full border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10"
                    onClick={handleDownloadResult}
                  >
                    <Download className="h-4 w-4 text-emerald-400" />
                    Download {result.comparison.outputFilename} (
                    {formatBytes(result.comparison.outputSizeBytes)})
                  </Button>
                )}

                {workflowState === 'READY TO DOWNLOAD' && result && (
                  <div className="flex items-center justify-center gap-2 pt-1 text-[11px] text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {result.totalFramesProcessed} frames verified ·{' '}
                      {result.comparison.audioSummary}
                    </span>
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
