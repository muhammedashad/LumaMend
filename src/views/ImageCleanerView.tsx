import * as React from 'react';
import JSZip from 'jszip';
import {
  Archive,
  CheckCircle2,
  Download,
  ImagePlus,
  Loader2,
  RotateCcw,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  analyzeImageWatermark,
  decodeImageFile,
  processDecodedImage,
  resolveOriginalImageFormat,
  validateImageFile,
  type DecodedImageContext,
  type ImageExportFormat,
  type ProcessedImageResult,
} from '@/engine/imagePipeline';
import { reconstructFullImage } from '@/engine/reverseAlpha';
import { reconstructHybridImage } from '@/engine/hybridPipeline';
import { buildWatermarkMaskLayers } from '@/engine/maskDetector';
import type {
  ManualBrushMaskData,
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkVariantId,
} from '@/engine/types';
import type { LumaMendPreferences, RecentJobEntry } from '@/lib/storage';
import { createSyntheticWatermarkedImageFile } from '@/lib/sampleGenerator';
import { formatBytes, triggerValidatedDownload } from '@/lib/utils';
import { Dropzone } from '@/components/studio/Dropzone';
import {
  BeforeAfterViewer,
  type BrushStrokePoint,
} from '@/components/studio/BeforeAfterViewer';
import { CalibrationPanel } from '@/components/studio/CalibrationPanel';
import { QualityInspectionPanel } from '@/components/studio/QualityInspectionPanel';
import {
  WorkflowStateBanner,
  type StudioWorkflowState,
} from '@/components/studio/WorkflowStateBanner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export interface ImageWorkspaceItem {
  id: string;
  decoded: DecodedImageContext;
  detection: WatermarkDetectionResult;
  calibration: WatermarkCalibration;
  exportFormat: ImageExportFormat;
  status: 'ready' | 'processing' | 'finalizing' | 'done' | 'error';
  error?: string;
  result?: ProcessedImageResult;
}

interface ImageCleanerViewProps {
  preferences: LumaMendPreferences;
  pendingFiles: File[];
  onConsumePendingFiles: () => void;
  onJobCompleted: (entry: RecentJobEntry) => void;
  defaultVariantOverride?: WatermarkVariantId;
  customHeading?: { title: string; subtitle: string };
}

export function ImageCleanerView({
  preferences,
  pendingFiles,
  onConsumePendingFiles,
  onJobCompleted,
  defaultVariantOverride,
  customHeading,
}: ImageCleanerViewProps) {
  const preferredVariant = defaultVariantOverride ?? preferences.defaultVariant;
  const [items, setItems] = React.useState<ImageWorkspaceItem[]>([]);
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [isValidatingFiles, setIsValidatingFiles] = React.useState(false);
  const [isBatchZipping, setIsBatchZipping] = React.useState(false);
  const [previewState, setPreviewState] = React.useState<{
    itemId: string;
    calibration: WatermarkCalibration;
    url: string | null;
    rgba: Uint8ClampedArray | null;
    refining: boolean;
  } | null>(null);
  const [maskOverlayUrl, setMaskOverlayUrl] = React.useState<string | null>(null);
  const [brushMode, setBrushMode] = React.useState<'off' | 'add' | 'erase'>('off');
  const [brushRadius, setBrushRadius] = React.useState(14);

  const itemsRef = React.useRef(items);
  React.useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const livePreviewUrlRef = React.useRef<string | null>(null);
  const maskOverlayUrlRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    return () => {
      if (livePreviewUrlRef.current && livePreviewUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(livePreviewUrlRef.current);
      }
      if (maskOverlayUrlRef.current && maskOverlayUrlRef.current.startsWith('blob:')) {
        URL.revokeObjectURL(maskOverlayUrlRef.current);
      }
      for (const item of itemsRef.current) {
        URL.revokeObjectURL(item.decoded.originalUrl);
        if (item.result?.url) URL.revokeObjectURL(item.result.url);
      }
    };
  }, []);

  const addFiles = React.useCallback(
    async (files: File[]) => {
      setUploadError(null);
      setIsValidatingFiles(true);
      const errors: string[] = [];
      const newItems: ImageWorkspaceItem[] = [];

      for (const file of files) {
        const val = validateImageFile(file);
        if (!val.valid) {
          errors.push(val.reason || `Unsupported file: ${file.name}`);
          continue;
        }
        try {
          const decoded = await decodeImageFile(file);
          const detection = analyzeImageWatermark(decoded, preferredVariant);
          const detectedCorner = detection.candidates[0]?.corner ?? 'bottom-right';
          const calibration: WatermarkCalibration = {
            variantId: preferredVariant,
            anchor: detectedCorner,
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
            showMaskOverlay: detection.status !== 'detected-validated',
          };
          newItems.push({
            id: `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            decoded,
            detection,
            calibration,
            exportFormat: preferences.defaultImageFormat,
            status: 'ready',
          });
        } catch (err) {
          errors.push(
            `${file.name}: ${err instanceof Error ? err.message : 'Failed to decode image.'}`
          );
        }
      }

      if (errors.length > 0) {
        setUploadError(errors.join(' '));
      }
      if (newItems.length > 0) {
        setItems((prev) => [...prev, ...newItems]);
        setSelectedId((cur) => cur ?? newItems[0].id);
      }
      setIsValidatingFiles(false);
    },
    [preferences, preferredVariant]
  );

  React.useEffect(() => {
    if (pendingFiles.length > 0) {
      const files = [...pendingFiles];
      onConsumePendingFiles();
      const t = window.setTimeout(() => void addFiles(files), 0);
      return () => window.clearTimeout(t);
    }
  }, [pendingFiles, onConsumePendingFiles, addFiles]);

  const activeItem = React.useMemo(
    () => items.find((i) => i.id === selectedId) ?? items[0] ?? null,
    [items, selectedId]
  );

  const activeItemId = activeItem?.id ?? null;
  const activeDecoded = activeItem?.decoded ?? null;
  const activeCalibration = activeItem?.calibration ?? null;
  const activeDetection = activeItem?.detection ?? null;
  const activeHasResult = Boolean(activeItem?.result);

  // Non-blocking Blob preview before final export (only recompute on item/calibration/detection/result changes, not status transitions)
  React.useEffect(() => {
    if (livePreviewUrlRef.current && livePreviewUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(livePreviewUrlRef.current);
      livePreviewUrlRef.current = null;
    }

    if (!activeItemId || !activeDecoded || !activeCalibration || !activeDetection || activeHasResult) {
      return;
    }

    let canceled = false;
    const renderRgbaToPreview = (rgba: Uint8ClampedArray, refining: boolean) => {
      if (!canceled) {
        setPreviewState((prev) => ({
          itemId: activeItemId,
          calibration: activeCalibration,
          url: prev?.itemId === activeItemId && prev.calibration === activeCalibration ? prev.url : null,
          rgba,
          refining,
        }));
      }
      const canvas = document.createElement('canvas');
      canvas.width = activeDecoded.width;
      canvas.height = activeDecoded.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.putImageData(
        new ImageData(
          new Uint8ClampedArray(rgba),
          activeDecoded.width,
          activeDecoded.height
        ),
        0,
        0
      );
      canvas.toBlob(
        (blob) => {
          if (canceled || !blob || blob.size === 0) return;
          if (livePreviewUrlRef.current && livePreviewUrlRef.current.startsWith('blob:')) {
            URL.revokeObjectURL(livePreviewUrlRef.current);
          }
          const objUrl = URL.createObjectURL(blob);
          livePreviewUrlRef.current = objUrl;
          setPreviewState((prev) => ({
            itemId: activeItemId,
            calibration: activeCalibration,
            url: objUrl,
            rgba: prev?.itemId === activeItemId && prev.calibration === activeCalibration ? prev.rgba : rgba,
            refining: prev?.itemId === activeItemId && prev.calibration === activeCalibration ? prev.refining : refining,
          }));
        },
        'image/png'
      );
    };

    const timer = window.setTimeout(() => {
      try {
        const rec = reconstructFullImage(
          activeDecoded.rgba,
          activeDecoded.width,
          activeDecoded.height,
          activeCalibration,
          activeDetection
        );

        const qMode = activeCalibration.reconstructionQuality ?? 'high';
        const poorReverseRecovery =
          !rec.metrics.validatedRecovery || rec.metrics.residualReductionPercent < 74;
        const needsNeuralLiveUpgrade =
          qMode !== 'standard' &&
          (activeDetection.detectionMode === 'bipolar-outline' ||
            Boolean(activeCalibration.manualBrushMask) ||
            (activeDetection.clippedPixelRatio ?? 0) > 0.08 ||
            poorReverseRecovery ||
            (qMode === 'maximum' && rec.metrics.residualReductionPercent < 93));

        renderRgbaToPreview(rec.outputRgba, needsNeuralLiveUpgrade);

        if (needsNeuralLiveUpgrade) {
          void reconstructHybridImage(
            activeDecoded.rgba,
            activeDecoded.width,
            activeDecoded.height,
            activeCalibration,
            activeDetection
          )
            .then((hyb) => {
              if (!canceled) {
                renderRgbaToPreview(hyb.outputRgba, false);
              }
            })
            .catch(() => {
              if (!canceled) {
                setPreviewState((prev) => (prev ? { ...prev, refining: false } : prev));
              }
            });
        }
      } catch {
        if (!canceled) {
          setPreviewState(null);
        }
      }
    }, 65);

    return () => {
      canceled = true;
      window.clearTimeout(timer);
    };
  }, [activeItemId, activeDecoded, activeCalibration, activeDetection, activeHasResult]);

  // 3-Layer mask visualization overlay URL
  React.useEffect(() => {
    if (maskOverlayUrlRef.current && maskOverlayUrlRef.current.startsWith('blob:')) {
      URL.revokeObjectURL(maskOverlayUrlRef.current);
      maskOverlayUrlRef.current = null;
    }

    if (!activeDecoded || !activeCalibration?.showMaskOverlay || !activeDetection) {
      return;
    }

    let canceled = false;
    const layers = buildWatermarkMaskLayers(
      activeDecoded.rgba,
      activeDecoded.width,
      activeDecoded.height,
      activeCalibration,
      activeDetection
    );

    const canvas = document.createElement('canvas');
    canvas.width = activeDecoded.width;
    canvas.height = activeDecoded.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const vis = new Uint8ClampedArray(activeDecoded.width * activeDecoded.height * 4);
    const { region } = layers;
    const brush = activeCalibration.manualBrushMask;
    for (let y = 0; y < region.height; y++) {
      for (let x = 0; x < region.width; x++) {
        const li = y * region.width + x;
        const gi = ((region.y + y) * activeDecoded.width + (region.x + x)) * 4;
        if (layers.mainMask[li] >= 0.25) {
          vis[gi] = 239;
          vis[gi + 1] = 68;
          vis[gi + 2] = 68;
          vis[gi + 3] = 175;
        } else if (layers.aaEdgeMask[li] >= 0.2) {
          vis[gi] = 250;
          vis[gi + 1] = 204;
          vis[gi + 2] = 21;
          vis[gi + 3] = 185;
        } else if (layers.safetyMask[li] >= 0.2) {
          vis[gi] = 56;
          vis[gi + 1] = 189;
          vis[gi + 2] = 248;
          vis[gi + 3] = 150;
        }
      }
    }
    if (brush) {
      const n = activeDecoded.width * activeDecoded.height;
      for (let i = 0; i < n; i++) {
        if (brush.addMask[i]) {
          const p = i * 4;
          vis[p] = 34;
          vis[p + 1] = 197;
          vis[p + 2] = 94;
          vis[p + 3] = 185;
        }
      }
    }

    ctx.putImageData(new ImageData(vis, activeDecoded.width, activeDecoded.height), 0, 0);
    canvas.toBlob(
      (blob) => {
        if (canceled || !blob || blob.size === 0) return;
        const url = URL.createObjectURL(blob);
        maskOverlayUrlRef.current = url;
        setMaskOverlayUrl(url);
      },
      'image/png'
    );

    return () => {
      canceled = true;
    };
  }, [activeDecoded, activeCalibration, activeDetection]);

  const updateItem = React.useCallback((id: string, patch: Partial<ImageWorkspaceItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }, []);

  const handleBrushStroke = React.useCallback(
    (points: BrushStrokePoint[]) => {
      if (!activeItem) return;
      const w = activeItem.decoded.width;
      const h = activeItem.decoded.height;
      const prev = activeItem.calibration.manualBrushMask;
      const addMask = prev ? new Uint8Array(prev.addMask) : new Uint8Array(w * h);
      const eraseMask = prev ? new Uint8Array(prev.eraseMask) : new Uint8Array(w * h);

      for (const pt of points) {
        const r2 = pt.radius * pt.radius;
        const y0 = Math.max(0, Math.floor(pt.y - pt.radius));
        const y1 = Math.min(h - 1, Math.ceil(pt.y + pt.radius));
        const x0 = Math.max(0, Math.floor(pt.x - pt.radius));
        const x1 = Math.min(w - 1, Math.ceil(pt.x + pt.radius));
        for (let y = y0; y <= y1; y++) {
          for (let x = x0; x <= x1; x++) {
            const dx = x - pt.x;
            const dy = y - pt.y;
            if (dx * dx + dy * dy <= r2) {
              const idx = y * w + x;
              if (pt.mode === 'add') {
                addMask[idx] = 1;
                eraseMask[idx] = 0;
              } else {
                eraseMask[idx] = 1;
                addMask[idx] = 0;
              }
            }
          }
        }
      }

      const nextBrush: ManualBrushMaskData = { width: w, height: h, addMask, eraseMask };
      updateItem(activeItem.id, {
        calibration: {
          ...activeItem.calibration,
          showMaskOverlay: true,
          manualBrushMask: nextBrush,
        },
        result: undefined,
        status: 'ready',
        error: undefined,
      });
    },
    [activeItem, updateItem]
  );

  const activeLivePreview =
    activeItem &&
    !activeItem.result &&
    previewState?.itemId === activeItem.id &&
    previewState.calibration === activeItem.calibration
      ? previewState
      : null;

  const displayedAfterUrl = activeItem ? (activeItem.result?.url ?? activeLivePreview?.url ?? null) : null;
  const isRefiningPreview = Boolean(activeLivePreview?.refining);
  const livePreviewRgba = activeLivePreview?.rgba ?? null;
  const displayedMaskOverlayUrl =
    activeItem && activeItem.calibration.showMaskOverlay ? maskOverlayUrl : null;

  const isSafeToProcess = (item: ImageWorkspaceItem): boolean =>
    item.detection.status === 'detected-validated' ||
    Boolean(item.calibration.forceApply) ||
    item.calibration.anchor === 'custom' ||
    Boolean(item.calibration.manualBrushMask?.addMask.some((v) => v > 0));

  const handleProcessOne = async (item: ImageWorkspaceItem) => {
    if (!isSafeToProcess(item)) {
      updateItem(item.id, {
        status: 'error',
        error:
          'Auto-erasure paused for low confidence. Enable Force Calibrated Apply, paint the mask manually, or select Custom Position.',
      });
      return;
    }
    if (item.result?.url) {
      URL.revokeObjectURL(item.result.url);
    }
    updateItem(item.id, { status: 'processing', error: undefined, result: undefined });
    try {
      const result = await processDecodedImage(
        item.decoded,
        item.calibration,
        item.detection,
        item.exportFormat,
        (phase) => updateItem(item.id, { status: phase })
      );
      if (!result.blob || result.blob.size === 0) {
        throw new Error('Export failed: output PNG Blob is empty.');
      }
      updateItem(item.id, { status: 'done', result });
      onJobCompleted({
        id: item.id,
        filename: item.decoded.file.name,
        outputFilename: result.report.outputFilename,
        mediaKind: 'image',
        dimensions: `${result.report.outputWidth}×${result.report.outputHeight}`,
        variantName: item.detection.selectedVariantName,
        qualityStatus: result.report.isLosslessExport ? 'Lossless PNG' : 'High-Quality Export',
        processedAt: Date.now(),
        sizeBytes: result.report.outputSizeBytes,
      });
    } catch (err) {
      updateItem(item.id, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Reconstruction failed.',
      });
    }
  };

  const handleProcessAll = async () => {
    for (const item of items) {
      if (item.status !== 'done') {
        await handleProcessOne(item);
      }
    }
  };

  const handleDownloadZip = async () => {
    const readyResults = items.filter((i) => i.result && i.result.blob.size > 0);
    if (readyResults.length === 0) return;
    setIsBatchZipping(true);
    try {
      const zip = new JSZip();
      for (const item of readyResults) {
        if (item.result) {
          zip.file(item.result.report.outputFilename, item.result.blob);
        }
      }
      const zipBlob = await zip.generateAsync({ type: 'blob' });
      triggerValidatedDownload(zipBlob, `lumamend_cleaned_images_${Date.now()}.zip`);
    } finally {
      setIsBatchZipping(false);
    }
  };

  const handleRemoveItem = (id: string) => {
    const target = items.find((i) => i.id === id);
    if (target) {
      URL.revokeObjectURL(target.decoded.originalUrl);
      if (target.result?.url) URL.revokeObjectURL(target.result.url);
    }
    const next = items.filter((i) => i.id !== id);
    setItems(next);
    if (selectedId === id) {
      setSelectedId(next[0]?.id ?? null);
    }
  };

  const handleResetWorkspace = () => {
    for (const item of items) {
      URL.revokeObjectURL(item.decoded.originalUrl);
      if (item.result?.url) URL.revokeObjectURL(item.result.url);
    }
    setItems([]);
    setSelectedId(null);
    setUploadError(null);
  };

  const handleLoadSample = async () => {
    const sampleVariant =
      preferredVariant === 'gemini-sparkle' ? 'gemini-sparkle' : 'flow-omni-sparkle-48';
    const sample = await createSyntheticWatermarkedImageFile(sampleVariant);
    await addFiles([sample]);
  };

  const doneCount = items.filter((i) => i.result && i.result.blob.size > 0).length;

  const workflowState: StudioWorkflowState = isValidatingFiles
    ? 'VALIDATING'
    : !activeItem
      ? uploadError
        ? 'ERROR'
        : 'IDLE'
      : activeItem.status === 'processing'
        ? 'PROCESSING'
        : activeItem.status === 'finalizing'
          ? 'FINALIZING'
          : activeItem.status === 'done' && activeItem.result && activeItem.result.blob.size > 0
            ? 'READY TO DOWNLOAD'
            : activeItem.status === 'error'
              ? 'ERROR'
              : 'FILE UPLOADED';

  const workflowDetail = activeItem
    ? `${activeItem.decoded.file.name} · ${activeItem.decoded.width}×${activeItem.decoded.height}`
    : uploadError ?? 'Upload PNG, JPG, JPEG, or WebP images to begin.';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
            {customHeading?.title ?? 'Image Cleaner'}
          </h1>
          <p className="text-sm text-[#9999AA]">
            {customHeading?.subtitle ??
              'Lossless reverse-alpha reconstruction for Flow Omni, Omni Flash & Gemini sparkle images. Pixels outside the watermark region remain 100% bit-exact.'}
          </p>
        </div>

        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={handleProcessAll}
            >
              <Wand2 className="h-4 w-4 text-[#8B5CF6]" />
              Process All ({items.length})
            </Button>
            {doneCount > 1 && (
              <Button
                type="button"
                size="sm"
                disabled={isBatchZipping}
                onClick={handleDownloadZip}
              >
                {isBatchZipping ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Archive className="h-4 w-4" />
                )}
                Download ZIP ({doneCount})
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleResetWorkspace}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </Button>
          </div>
        )}
      </div>

      <WorkflowStateBanner state={workflowState} detail={workflowDetail} />

      <Dropzone
        accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
        multiple
        compact={items.length > 0}
        modeIcon="image"
        title={
          items.length === 0
            ? 'Drop Google Flow Omni images here'
            : 'Drop more images to add to workspace'
        }
        subtitle="Supports single or batch PNG, JPG, JPEG, and WebP images with preserved dimensions and ICC color profiles."
        formatsLabel="PNG · JPG · JPEG · WEBP"
        error={uploadError}
        onFilesSelected={addFiles}
        extraAction={
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handleLoadSample}
            disabled={isValidatingFiles}
          >
            <Sparkles className="h-3.5 w-3.5 text-[#8B5CF6]" />
            Try Synthetic Test Frame
          </Button>
        }
      />

      {items.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {items.map((item) => {
            const isActive = activeItem?.id === item.id;
            return (
              <div
                key={item.id}
                onClick={() => setSelectedId(item.id)}
                className={`group flex items-center gap-2.5 rounded-xl border px-3 py-2 text-xs cursor-pointer transition-all ${
                  isActive
                    ? 'border-[#8B5CF6] bg-[#191924] text-[#F8F8FC]'
                    : 'border-[#292938] bg-[#12121A] text-[#9999AA] hover:border-[#3d3d56]'
                }`}
              >
                <img
                  src={item.decoded.originalUrl}
                  alt={item.decoded.file.name}
                  className="h-8 w-8 rounded-md object-cover border border-[#292938]"
                />
                <div className="max-w-[150px]">
                  <p className="truncate font-medium text-[#F8F8FC]">
                    {item.decoded.file.name}
                  </p>
                  <p className="font-mono text-[10px] text-[#9999AA]">
                    {item.decoded.width}×{item.decoded.height} ·{' '}
                    {item.status === 'done'
                      ? 'Ready'
                      : item.status === 'processing'
                        ? 'Processing'
                        : item.status === 'finalizing'
                          ? 'Finalizing'
                          : `${Math.round(item.detection.confidence * 100)}% match`}
                  </p>
                </div>
                {item.status === 'done' && (
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                )}
                <button
                  type="button"
                  aria-label={`Remove ${item.decoded.file.name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    handleRemoveItem(item.id);
                  }}
                  className="ml-1 rounded p-1 text-[#9999AA] hover:bg-rose-500/15 hover:text-rose-300 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}

      {activeItem && (
        <div className="grid gap-6 xl:grid-cols-[minmax(0,1.45fr)_390px] min-w-0">
          <div className="space-y-6 min-w-0">
            <BeforeAfterViewer
              beforeUrl={activeItem.decoded.originalUrl}
              afterUrl={displayedAfterUrl}
              width={activeItem.decoded.width}
              height={activeItem.decoded.height}
              roi={
                activeItem.result?.report.appliedRegion ??
                activeItem.detection.region
              }
              beforeLabel="Original Image"
              afterLabel={
                activeItem.result
                  ? 'Cleaned Output'
                  : isRefiningPreview
                    ? 'Refining via LaMa AI...'
                    : 'Live Calibration Preview'
              }
              maskOverlayUrl={displayedMaskOverlayUrl}
              showMaskOverlay={Boolean(activeItem.calibration.showMaskOverlay)}
              brushMode={brushMode}
              brushRadius={brushRadius}
              onBrushStroke={handleBrushStroke}
            />

            {activeItem.result && (
              <QualityInspectionPanel imageReport={activeItem.result.report} />
            )}
          </div>

          <div className="space-y-4">
            <CalibrationPanel
              mediaWidth={activeItem.decoded.width}
              mediaHeight={activeItem.decoded.height}
              sourceRgba={activeItem.decoded.rgba}
              detection={activeItem.detection}
              calibration={activeItem.calibration}
              brushMode={brushMode}
              onBrushModeChange={setBrushMode}
              brushRadius={brushRadius}
              onBrushRadiusChange={setBrushRadius}
              hasBrushStrokes={Boolean(activeItem.calibration.manualBrushMask)}
              previewAfterRgba={activeItem.result?.cleanedRgba ?? livePreviewRgba}
              isRefiningPreview={isRefiningPreview && !activeItem.result}
              onClearBrushMask={() => {
                setBrushMode('off');
                updateItem(activeItem.id, {
                  calibration: {
                    ...activeItem.calibration,
                    manualBrushMask: undefined,
                  },
                  result: undefined,
                  status: 'ready',
                  error: undefined,
                });
              }}
              onCalibrationChange={(nextCal) =>
                updateItem(activeItem.id, {
                  calibration: nextCal,
                  result: undefined,
                  status: 'ready',
                  error: undefined,
                })
              }
              onReanalyze={() => {
                const det = analyzeImageWatermark(
                  activeItem.decoded,
                  activeItem.calibration.variantId
                );
                updateItem(activeItem.id, {
                  detection: det,
                  calibration: {
                    ...activeItem.calibration,
                    anchor: det.candidates[0]?.corner ?? 'bottom-right',
                    scale: det.scale,
                    alphaGain: det.recommendedAlphaGain,
                    offsetX: 0,
                    offsetY: 0,
                  },
                  result: undefined,
                  status: 'ready',
                  error: undefined,
                });
              }}
              extraControls={
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#9999AA]">Export Quality Option</span>
                    <span className="font-mono text-[11px] text-[#D8C7FF]">
                      {activeItem.exportFormat === 'image/png' ? 'Lossless PNG' : 'Original Format'}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        updateItem(activeItem.id, {
                          exportFormat: 'image/png',
                          result: undefined,
                          status: 'ready',
                          error: undefined,
                        })
                      }
                      className={`rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer ${
                        activeItem.exportFormat === 'image/png'
                          ? 'border-[#8B5CF6] bg-[#191924] text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC]'
                      }`}
                    >
                      <span className="block font-semibold">PNG Lossless</span>
                      <span className="block text-[10px] text-emerald-300/90">
                        Exact pixels + ICC
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        updateItem(activeItem.id, {
                          exportFormat: resolveOriginalImageFormat(activeItem.decoded.file),
                          result: undefined,
                          status: 'ready',
                          error: undefined,
                        })
                      }
                      className={`rounded-lg border px-2.5 py-2 text-left text-[11px] transition-colors cursor-pointer ${
                        activeItem.exportFormat !== 'image/png'
                          ? 'border-[#8B5CF6] bg-[#191924] text-[#F8F8FC]'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:text-[#F8F8FC]'
                      }`}
                    >
                      <span className="block font-semibold">Original Format</span>
                      <span className="block text-[10px] text-[#9999AA]">
                        {(() => {
                          const origFmt = resolveOriginalImageFormat(activeItem.decoded.file);
                          if (origFmt === 'image/png') return '.png (Lossless)';
                          return `.${origFmt.replace('image/', '')} (High Quality)`;
                        })()}
                      </span>
                    </button>
                  </div>
                </div>
              }
            />

            <Card>
              <CardContent className="p-4 space-y-3">
                <div className="flex items-center justify-between text-xs text-[#9999AA]">
                  <span>Original Dimensions</span>
                  <span className="font-mono text-[#F8F8FC]">
                    {activeItem.decoded.width} × {activeItem.decoded.height} ·{' '}
                    {formatBytes(activeItem.decoded.file.size)}
                  </span>
                </div>

                {activeItem.error && (
                  <div className="space-y-2 rounded-lg border border-rose-500/35 bg-rose-500/10 p-3 text-xs text-rose-200">
                    <p>{activeItem.error}</p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => handleProcessOne(activeItem)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Retry Export
                    </Button>
                  </div>
                )}

                {!isSafeToProcess(activeItem) && (
                  <p className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                    Low detection confidence: auto-erasure is paused so image details are not modified blindly. Inspect the highlighted mask, paint manually with Brush, set Custom Position, or enable <strong>Force Calibrated Apply</strong>.
                  </p>
                )}

                {activeItem.decoded.colorMetadata.c2paPresent && (
                  <p className="rounded-lg border border-sky-500/30 bg-sky-500/10 px-3 py-2 text-[11px] text-sky-200">
                    {activeItem.decoded.colorMetadata.c2paNote ??
                      'C2PA Content Credentials detected in container metadata (not forged or fabricated).'}
                  </p>
                )}

                <Button
                  type="button"
                  size="lg"
                  className="w-full"
                  disabled={
                    activeItem.status === 'processing' ||
                    activeItem.status === 'finalizing' ||
                    !isSafeToProcess(activeItem)
                  }
                  onClick={() => handleProcessOne(activeItem)}
                >
                  {activeItem.status === 'processing' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Reconstructing Pixels...
                    </>
                  ) : activeItem.status === 'finalizing' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Finalizing &amp; Verifying PNG...
                    </>
                  ) : (
                    <>
                      <ImagePlus className="h-4 w-4" />
                      {activeItem.result ? 'Re-Process & Export' : 'Process & Export Clean Image'}
                    </>
                  )}
                </Button>

                {workflowState === 'READY TO DOWNLOAD' && activeItem.result && (
                  <Button
                    type="button"
                    variant="secondary"
                    size="lg"
                    className="w-full border-emerald-500/40 text-emerald-200 hover:bg-emerald-500/10"
                    onClick={() =>
                      triggerValidatedDownload(
                        activeItem.result!.blob,
                        activeItem.result!.report.outputFilename
                      )
                    }
                  >
                    <Download className="h-4 w-4 text-emerald-400" />
                    Download {activeItem.result.report.outputFilename} (
                    {formatBytes(activeItem.result.report.outputSizeBytes)})
                  </Button>
                )}

                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1 text-[11px] text-[#9999AA]">
                  <Badge variant="secondary" className="text-[10px]">
                    SynthID Signal Untouched
                  </Badge>
                  {activeItem.decoded.colorMetadata.c2paPresent && (
                    <Badge variant="blue" className="text-[10px]">
                      C2PA Detected
                    </Badge>
                  )}
                </div>
              </CardContent>
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
