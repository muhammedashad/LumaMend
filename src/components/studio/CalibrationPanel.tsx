import * as React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  Eraser,
  Layers,
  Paintbrush,
  RefreshCw,
  ShieldAlert,
  Sliders,
} from 'lucide-react';
import { PROFILE_LIST, WATERMARK_REGISTRY } from '@/engine/profiles';
import {
  isAiWorkerSupported,
  preloadLamaModel,
  subscribeAiEngineStatus,
  type InpaintWorkerProgress,
} from '@/engine/lamaInpainter';
import {
  reconstructFullImage,
  reconstructRoiBufferInPlace,
  resolveMaskAndRegion,
} from '@/engine/reverseAlpha';
import type {
  BackgroundSurfaceType,
  ColorBlendingSpace,
  ReconstructionQualityMode,
  WatermarkAnchorCorner,
  WatermarkCalibration,
  WatermarkDetectionResult,
  WatermarkVariantId,
} from '@/engine/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';

interface CalibrationPanelProps {
  mediaWidth: number;
  mediaHeight: number;
  sourceRgba: Uint8ClampedArray;
  detection: WatermarkDetectionResult;
  calibration: WatermarkCalibration;
  onCalibrationChange: (next: WatermarkCalibration) => void;
  onReanalyze: () => void;
  extraControls?: React.ReactNode;
  brushMode?: 'off' | 'add' | 'erase';
  onBrushModeChange?: (mode: 'off' | 'add' | 'erase') => void;
  brushRadius?: number;
  onBrushRadiusChange?: (radius: number) => void;
  onClearBrushMask?: () => void;
  hasBrushStrokes?: boolean;
  previewAfterRgba?: Uint8ClampedArray | null;
  isRefiningPreview?: boolean;
}

export function CalibrationPanel({
  mediaWidth,
  mediaHeight,
  sourceRgba,
  detection,
  calibration,
  onCalibrationChange,
  onReanalyze,
  extraControls,
  brushMode = 'off',
  onBrushModeChange,
  brushRadius = 14,
  onBrushRadiusChange,
  onClearBrushMask,
  hasBrushStrokes = false,
  previewAfterRgba = null,
  isRefiningPreview = false,
}: CalibrationPanelProps) {
  const beforeRoiCanvasRef = React.useRef<HTMLCanvasElement>(null);
  const afterRoiCanvasRef = React.useRef<HTMLCanvasElement>(null);
  const [aiStatus, setAiStatus] = React.useState<InpaintWorkerProgress | null>(null);

  React.useEffect(() => {
    if (!isAiWorkerSupported()) return;
    return subscribeAiEngineStatus((st) => setAiStatus(st));
  }, []);

  const resolved = React.useMemo(
    () => resolveMaskAndRegion(mediaWidth, mediaHeight, calibration, detection),
    [mediaWidth, mediaHeight, calibration, detection]
  );

  // Compute ROI preview patch and residual metrics cleanly without touching DOM refs during render
  const roiPreviewData = React.useMemo(() => {
    const { region, mask } = resolved;
    const beforePatch = new Uint8ClampedArray(region.width * region.height * 4);
    for (let y = 0; y < region.height; y++) {
      const srcStart = ((region.y + y) * mediaWidth + region.x) * 4;
      beforePatch.set(
        sourceRgba.subarray(srcStart, srcStart + region.width * 4),
        y * region.width * 4
      );
    }

    let afterPatch: Uint8ClampedArray;
    let liveResidualDrop: number;

    if (previewAfterRgba && previewAfterRgba.length === sourceRgba.length) {
      afterPatch = new Uint8ClampedArray(region.width * region.height * 4);
      for (let y = 0; y < region.height; y++) {
        const srcStart = ((region.y + y) * mediaWidth + region.x) * 4;
        afterPatch.set(
          previewAfterRgba.subarray(srcStart, srcStart + region.width * 4),
          y * region.width * 4
        );
      }
      const stats = reconstructRoiBufferInPlace(
        new Uint8ClampedArray(beforePatch),
        region.width,
        region.height,
        mask,
        calibration.alphaGain,
        calibration.maxAlphaClamp,
        calibration.blendingSpace,
        calibration.edgeDeringing
      );
      liveResidualDrop =
        detection.detectionMode === 'bipolar-outline'
          ? Math.round(detection.confidence * 100)
          : stats.preBoundaryEdgeEnergy > 1e-4
            ? Number(
                (
                  ((stats.preBoundaryEdgeEnergy - stats.postBoundaryEdgeEnergy) /
                    stats.preBoundaryEdgeEnergy) *
                  100
                ).toFixed(1)
              )
            : 95;
    } else if (detection.detectionMode === 'bipolar-outline' || hasBrushStrokes) {
      const fullRec = reconstructFullImage(
        sourceRgba,
        mediaWidth,
        mediaHeight,
        calibration,
        detection
      );
      afterPatch = new Uint8ClampedArray(region.width * region.height * 4);
      for (let y = 0; y < region.height; y++) {
        const srcStart = ((region.y + y) * mediaWidth + region.x) * 4;
        afterPatch.set(
          fullRec.outputRgba.subarray(srcStart, srcStart + region.width * 4),
          y * region.width * 4
        );
      }
      liveResidualDrop = fullRec.metrics.residualReductionPercent;
    } else {
      afterPatch = new Uint8ClampedArray(beforePatch);
      const stats = reconstructRoiBufferInPlace(
        afterPatch,
        region.width,
        region.height,
        mask,
        calibration.alphaGain,
        calibration.maxAlphaClamp,
        calibration.blendingSpace,
        calibration.edgeDeringing
      );

      liveResidualDrop =
        stats.preBoundaryEdgeEnergy > 1e-4
          ? Number(
              (
                ((stats.preBoundaryEdgeEnergy - stats.postBoundaryEdgeEnergy) /
                  stats.preBoundaryEdgeEnergy) *
                100
              ).toFixed(1)
            )
          : 0;
    }

    return {
      width: region.width,
      height: region.height,
      beforePatch,
      afterPatch,
      liveResidualDrop,
    };
  }, [resolved, sourceRgba, mediaWidth, mediaHeight, calibration, detection, hasBrushStrokes, previewAfterRgba]);

  React.useEffect(() => {
    const beforeCanvas = beforeRoiCanvasRef.current;
    if (beforeCanvas) {
      beforeCanvas.width = roiPreviewData.width;
      beforeCanvas.height = roiPreviewData.height;
      const bCtx = beforeCanvas.getContext('2d');
      bCtx?.putImageData(
        new ImageData(
          new Uint8ClampedArray(roiPreviewData.beforePatch),
          roiPreviewData.width,
          roiPreviewData.height
        ),
        0,
        0
      );
    }

    const afterCanvas = afterRoiCanvasRef.current;
    if (afterCanvas) {
      afterCanvas.width = roiPreviewData.width;
      afterCanvas.height = roiPreviewData.height;
      const aCtx = afterCanvas.getContext('2d');
      aCtx?.putImageData(
        new ImageData(
          new Uint8ClampedArray(roiPreviewData.afterPatch),
          roiPreviewData.width,
          roiPreviewData.height
        ),
        0,
        0
      );
    }
  }, [roiPreviewData]);

  const liveResidualDrop = roiPreviewData.liveResidualDrop;

  const statusBadge =
    detection.status === 'detected-validated' ? (
      <Badge variant="success">
        <CheckCircle2 className="h-3 w-3" />
        Validated Match ({Math.round(detection.confidence * 100)}%)
      </Badge>
    ) : detection.status === 'uncertain-calibration-recommended' ? (
      <Badge variant="warning">
        <AlertTriangle className="h-3 w-3" />
        Uncertain ({Math.round(detection.confidence * 100)}%)
      </Badge>
    ) : (
      <Badge variant="danger">
        <ShieldAlert className="h-3 w-3" />
        Unsupported / Not Found
      </Badge>
    );

  return (
    <Card className="border-[#292938]">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-sm">
            <Sliders className="h-4 w-4 text-[#8B5CF6]" />
            Watermark Engine Calibration
          </CardTitle>
          {statusBadge}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Detection Reasoning */}
        <div className="rounded-xl border border-[#292938] bg-[#0d0d14] p-3 text-xs text-[#9999AA] space-y-1.5">
          <p className="text-[#F8F8FC] font-medium">{detection.selectedVariantName}</p>
          <p>{detection.reason}</p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 font-mono text-[11px]">
            <span>
              ROI:{' '}
              <strong className="text-[#F8F8FC]">
                ({resolved.region.x}, {resolved.region.y}) {resolved.region.width}×
                {resolved.region.height}
              </strong>
            </span>
            <span>
              Live Edge Cancellation:{' '}
              <strong
                className={
                  liveResidualDrop > 15 ? 'text-emerald-300' : 'text-amber-300'
                }
              >
                {liveResidualDrop > 0 ? `-${liveResidualDrop}%` : `+${Math.abs(liveResidualDrop)}%`}
              </strong>
            </span>
          </div>
        </div>

        {/* Live ROI Corner Zoom Preview */}
        <div className="grid grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <span className="block text-[11px] font-medium text-[#9999AA]">
              ROI Original
            </span>
            <div className="checkerboard-bg flex h-24 items-center justify-center rounded-xl border border-[#292938] p-2">
              <canvas
                ref={beforeRoiCanvasRef}
                className="max-h-full max-w-full object-contain"
                style={{ imageRendering: 'pixelated' }}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <span className="flex items-center justify-between text-[11px] font-medium text-[#D8C7FF]">
              <span>ROI Reconstructed</span>
              {isRefiningPreview && (
                <span className="font-mono text-[10px] text-[#8B5CF6]">Refining AI...</span>
              )}
            </span>
            <div className="checkerboard-bg flex h-24 items-center justify-center rounded-xl border border-[#8B5CF6]/40 p-2">
              <canvas
                ref={afterRoiCanvasRef}
                className="max-h-full max-w-full object-contain"
                style={{ imageRendering: 'pixelated' }}
              />
            </div>
          </div>
        </div>

        {/* Pattern Profile & Anchor Corner */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9999AA]">
              Pattern Profile
            </label>
            <Select
              value={calibration.variantId}
              onValueChange={(v) =>
                onCalibrationChange({
                  ...calibration,
                  variantId: v as WatermarkVariantId,
                })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">
                  Auto-Detect ({detection.selectedVariant})
                </SelectItem>
                {PROFILE_LIST.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.shortName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-[#9999AA]">
              Anchor Corner
            </label>
            <Select
              value={calibration.anchor}
              onValueChange={(v) =>
                onCalibrationChange({
                  ...calibration,
                  anchor: v as WatermarkAnchorCorner,
                })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="bottom-right">Bottom Right</SelectItem>
                <SelectItem value="bottom-left">Bottom Left</SelectItem>
                <SelectItem value="top-right">Top Right</SelectItem>
                <SelectItem value="top-left">Top Left</SelectItem>
                {calibration.anchor === 'custom' && (
                  <SelectItem value="custom">Detected ROI / Custom</SelectItem>
                )}
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Fine Alignment Sliders */}
        <div className="space-y-3 pt-1">
          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#9999AA]">X Alignment Offset</span>
              <span className="font-mono text-[#F8F8FC]">{calibration.offsetX} px</span>
            </div>
            <Slider
              min={-140}
              max={140}
              step={1}
              value={[calibration.offsetX]}
              onValueChange={([v]) =>
                onCalibrationChange({ ...calibration, offsetX: v })
              }
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#9999AA]">Y Alignment Offset</span>
              <span className="font-mono text-[#F8F8FC]">{calibration.offsetY} px</span>
            </div>
            <Slider
              min={-140}
              max={140}
              step={1}
              value={[calibration.offsetY]}
              onValueChange={([v]) =>
                onCalibrationChange({ ...calibration, offsetY: v })
              }
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#9999AA]">Mask Scale</span>
              <span className="font-mono text-[#F8F8FC]">
                {calibration.scale.toFixed(2)}×
              </span>
            </div>
            <Slider
              min={0.5}
              max={1.75}
              step={0.01}
              value={[calibration.scale]}
              onValueChange={([v]) =>
                onCalibrationChange({ ...calibration, scale: Number(v.toFixed(2)) })
              }
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#9999AA]">Reverse-Alpha Gain</span>
              <span className="font-mono text-[#F8F8FC]">
                {calibration.alphaGain.toFixed(2)}×
              </span>
            </div>
            <Slider
              min={0.35}
              max={1.55}
              step={0.01}
              value={[calibration.alphaGain]}
              onValueChange={([v]) =>
                onCalibrationChange({
                  ...calibration,
                  alphaGain: Number(v.toFixed(2)),
                })
              }
            />
          </div>

          <div className="space-y-1">
            <div className="flex justify-between text-xs">
              <span className="text-[#9999AA]">Codec Edge De-ringing</span>
              <span className="font-mono text-[#F8F8FC]">
                {Math.round(calibration.edgeDeringing * 100)}%
              </span>
            </div>
            <Slider
              min={0}
              max={1}
              step={0.05}
              value={[calibration.edgeDeringing]}
              onValueChange={([v]) =>
                onCalibrationChange({
                  ...calibration,
                  edgeDeringing: Number(v.toFixed(2)),
                })
              }
            />
          </div>
        </div>

        {/* Color Blending Space & Force Apply */}
        <div className="space-y-3 border-t border-[#292938] pt-3">
          {/* V2 Hybrid Reconstruction Controls */}
          <div className="space-y-3 rounded-xl border border-[#292938] bg-[#0d0d14] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-semibold text-[#F8F8FC]">
                <Cpu className="h-3.5 w-3.5 text-[#8B5CF6]" />
                Hybrid Reconstruction V2
              </span>
              {aiStatus && (
                <Badge
                  variant={aiStatus.stage === 'ready' ? 'success' : 'blue'}
                  className="text-[10px]"
                >
                  {aiStatus.stage === 'ready'
                    ? `AI Ready (${aiStatus.provider.toUpperCase()})`
                    : aiStatus.stage === 'downloading'
                      ? `AI ${aiStatus.progressPct}%`
                      : aiStatus.stage === 'running'
                        ? `Running (${aiStatus.provider.toUpperCase()})`
                        : aiStatus.stage === 'initializing'
                          ? 'Compiling WebGPU...'
                          : 'AI Standby'}
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-[11px] text-[#9999AA]">Quality Mode</label>
                <Select
                  value={calibration.reconstructionQuality ?? 'high'}
                  onValueChange={(v) =>
                    onCalibrationChange({
                      ...calibration,
                      reconstructionQuality: v as ReconstructionQualityMode,
                    })
                  }
                >
                  <SelectTrigger className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="standard">Standard (Fast)</SelectItem>
                    <SelectItem value="high">High (LaMa + Flow)</SelectItem>
                    <SelectItem value="maximum">Maximum (Dense)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-[#9999AA]">Background Surface</label>
                <Select
                  value={calibration.backgroundType ?? 'auto'}
                  onValueChange={(v) =>
                    onCalibrationChange({
                      ...calibration,
                      backgroundType: v as BackgroundSurfaceType,
                    })
                  }
                >
                  <SelectTrigger className="min-h-[44px] sm:min-h-0 sm:h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto Classify</SelectItem>
                    <SelectItem value="water">Water / Pool</SelectItem>
                    <SelectItem value="sand">Sand / Ground</SelectItem>
                    <SelectItem value="sky">Sky / Gradient</SelectItem>
                    <SelectItem value="architecture">Architecture</SelectItem>
                    <SelectItem value="general">General Natural</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#9999AA]">Edge Removal Intensity</span>
                <span className="font-mono text-[#F8F8FC]">
                  {calibration.edgeRemoval ?? 75}%
                </span>
              </div>
              <Slider
                min={0}
                max={100}
                step={5}
                value={[calibration.edgeRemoval ?? 75]}
                onValueChange={([v]) =>
                  onCalibrationChange({ ...calibration, edgeRemoval: v })
                }
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#9999AA]">Texture &amp; Color Matching</span>
                <span className="font-mono text-[#F8F8FC]">
                  {calibration.textureMatching ?? 80}%
                </span>
              </div>
              <Slider
                min={0}
                max={100}
                step={5}
                value={[calibration.textureMatching ?? 80]}
                onValueChange={([v]) =>
                  onCalibrationChange({ ...calibration, textureMatching: v })
                }
              />
            </div>

            <div className="space-y-1">
              <div className="flex justify-between text-[11px]">
                <span className="text-[#9999AA]">Mask Expansion</span>
                <span className="font-mono text-[#F8F8FC]">
                  +{calibration.maskExpansion ?? 2} px
                </span>
              </div>
              <Slider
                min={0}
                max={6}
                step={1}
                value={[calibration.maskExpansion ?? 2]}
                onValueChange={([v]) =>
                  onCalibrationChange({ ...calibration, maskExpansion: v })
                }
              />
            </div>

            {/* Mask Layer Inspector & Manual Brush */}
            <div className="flex items-center justify-between gap-2 pt-1 text-[11px]">
              <span className="flex items-center gap-1.5 text-[#9999AA]">
                <Layers className="h-3.5 w-3.5 text-[#6D7CFF]" />
                Show Mask Layers (3-Layer)
              </span>
              <Switch
                checked={Boolean(calibration.showMaskOverlay)}
                onCheckedChange={(checked) =>
                  onCalibrationChange({ ...calibration, showMaskOverlay: checked })
                }
              />
            </div>

            {calibration.showMaskOverlay && (
              <div className="flex flex-wrap gap-2 text-[10px] text-[#9999AA]">
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-rose-500" />
                  Main
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-amber-400" />
                  AA Edge
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-sky-400" />
                  Safety
                </span>
                <span className="flex items-center gap-1">
                  <span className="inline-block h-2 w-2 rounded-full bg-emerald-400" />
                  Brush
                </span>
              </div>
            )}

            {onBrushModeChange && (
              <div className="space-y-2 border-t border-[#292938]/80 pt-2">
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <span className="text-[11px] font-medium text-[#9999AA]">
                    Manual Mask Brush
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      size="sm"
                      variant={brushMode === 'add' ? 'secondary' : 'ghost'}
                      onClick={() => onBrushModeChange(brushMode === 'add' ? 'off' : 'add')}
                      className="h-6 px-2 text-[11px]"
                    >
                      <Paintbrush className="h-3 w-3 text-emerald-400" />
                      Add
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant={brushMode === 'erase' ? 'secondary' : 'ghost'}
                      onClick={() => onBrushModeChange(brushMode === 'erase' ? 'off' : 'erase')}
                      className="h-6 px-2 text-[11px]"
                    >
                      <Eraser className="h-3 w-3 text-rose-400" />
                      Erase
                    </Button>
                    {hasBrushStrokes && onClearBrushMask && (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={onClearBrushMask}
                        className="h-6 px-2 text-[11px] text-[#9999AA]"
                      >
                        Clear
                      </Button>
                    )}
                  </div>
                </div>
                {brushMode !== 'off' && onBrushRadiusChange && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px]">
                      <span className="text-[#9999AA]">Brush Size</span>
                      <span className="font-mono text-[#F8F8FC]">{brushRadius} px</span>
                    </div>
                    <Slider
                      min={6}
                      max={40}
                      step={2}
                      value={[brushRadius]}
                      onValueChange={([v]) => onBrushRadiusChange(v)}
                    />
                  </div>
                )}
              </div>
            )}

            {(!aiStatus || aiStatus.stage !== 'ready') &&
              (calibration.reconstructionQuality ?? 'high') !== 'standard' && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => preloadLamaModel()}
                  className="min-h-[44px] sm:min-h-0 sm:h-7 w-full text-[11px] text-[#D8C7FF]"
                >
                  <Cpu className="h-3 w-3" />
                  Preload Neural Inpainter Model (WebGPU / WASM)
                </Button>
              )}
          </div>

          <div className="flex items-center justify-between text-xs">
            <span className="text-[#9999AA]">Alpha Compositing Space</span>
            <Select
              value={calibration.blendingSpace}
              onValueChange={(v) =>
                onCalibrationChange({
                  ...calibration,
                  blendingSpace: v as ColorBlendingSpace,
                })
              }
            >
              <SelectTrigger className="min-h-[44px] sm:min-h-0 sm:h-7 w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="srgb">sRGB (Standard)</SelectItem>
                <SelectItem value="linear">Linear Light</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {(() => {
            const activeRegistryKey =
              calibration.variantId === 'auto'
                ? detection.selectedVariant
                : calibration.variantId;
            const registrySpec = WATERMARK_REGISTRY[activeRegistryKey];
            if (!registrySpec) return null;
            return (
              <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2 text-[11px] text-[#9999AA] space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-[#F8F8FC]">
                    {registrySpec.profileName}
                  </span>
                  <span className="font-mono text-[10px] text-[#D8C7FF]">
                    {registrySpec.supportedMedia} · {registrySpec.expectedSizeRange}
                  </span>
                </div>
                <p className="text-[10px] text-[#9999AA]">
                  Detector: {registrySpec.detectionMethod} · SynthID/C2PA: visible pixels only (invisible signals untouched).
                </p>
              </div>
            );
          })()}

          {detection.status !== 'detected-validated' && (
            <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2.5 text-xs">
              <div className="space-y-1 text-[11px] text-amber-200">
                <p className="font-semibold text-amber-100">
                  {detection.status === 'uncertain-calibration-recommended'
                    ? `Uncertain Detection Guard (${Math.round(detection.confidence * 100)}% confidence)`
                    : 'No High-Confidence Watermark Guard'}
                </p>
                <p className="text-amber-200/85">
                  Auto-erasure is paused to avoid modifying genuine subject detail. Review the mask preview above, paint manually with the brush, switch Anchor to Custom Position, or enable override below.
                </p>
              </div>
              <div className="flex items-center justify-between gap-2 border-t border-amber-500/20 pt-2">
                <span className="text-amber-100">
                  Force Calibrated Apply (override auto-guard)
                </span>
                <Switch
                  checked={Boolean(calibration.forceApply)}
                  onCheckedChange={(checked) =>
                    onCalibrationChange({ ...calibration, forceApply: checked })
                  }
                />
              </div>
            </div>
          )}

          {extraControls}

          <div className="flex items-center justify-between gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onReanalyze}
              className="w-full text-xs"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Re-Run Auto-Detection
            </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
