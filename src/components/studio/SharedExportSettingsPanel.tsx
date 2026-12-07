import { AlertTriangle, CheckCircle2, Info, ShieldCheck } from 'lucide-react';
import type { HardwareCapabilityProfile, VideoEncoderChoice } from '@/engine/capabilities';
import {
  EXPORT_QUALITY_TIERS,
  type ConcreteImageMime,
  type EnhancedImageFormat,
  type ExportQualityTier,
} from '@/engine/imageCodec';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBytes } from '@/lib/utils';

export interface SharedExportSummaryMetrics {
  originalSizeBytes?: number;
  estimatedOutputSizeLabel?: string;
  actualOutputSizeBytes?: number;
  originalDimensions?: string;
  outputDimensions?: string;
  processingTimeMs?: number;
  isLossless?: boolean;
  outputFormatLabel?: string;
}

interface SharedExportSettingsPanelProps {
  mediaKind: 'image' | 'video';
  // Image format selection
  imageFormat?: EnhancedImageFormat;
  onImageFormatChange?: (format: EnhancedImageFormat) => void;
  resolvedImageMime?: ConcreteImageMime;
  // Video codec selection
  videoCodec?: VideoEncoderChoice;
  onVideoCodecChange?: (codec: VideoEncoderChoice) => void;
  capabilities?: HardwareCapabilityProfile | null;
  // Shared Quality Tier
  qualityTier: ExportQualityTier;
  onQualityTierChange: (tier: ExportQualityTier) => void;
  qualityTierLockedByTargetSize?: boolean;
  // Summary Readout
  metrics?: SharedExportSummaryMetrics;
  extraControls?: React.ReactNode;
  title?: string;
}

const IMAGE_FORMAT_OPTIONS: Array<{
  id: EnhancedImageFormat;
  label: string;
  tag: string;
}> = [
  { id: 'original', label: 'Original', tag: 'Match source' },
  { id: 'image/webp', label: 'WebP', tag: 'Lossy + Alpha' },
  { id: 'image/avif', label: 'AVIF', tag: 'Lossy High Eff.' },
  { id: 'image/jpeg', label: 'JPEG', tag: 'Lossy' },
  { id: 'image/png', label: 'PNG', tag: 'Lossless' },
];

const VIDEO_CODEC_ORDER: VideoEncoderChoice[] = ['h264', 'h265', 'av1', 'vp9'];

export function SharedExportSettingsPanel({
  mediaKind,
  imageFormat = 'image/webp',
  onImageFormatChange,
  resolvedImageMime,
  videoCodec = 'h264',
  onVideoCodecChange,
  capabilities,
  qualityTier,
  onQualityTierChange,
  qualityTierLockedByTargetSize = false,
  metrics,
  extraControls,
  title = 'Export Settings',
}: SharedExportSettingsPanelProps) {
  const effectiveImageMime = resolvedImageMime ?? (imageFormat === 'original' ? 'image/png' : imageFormat);
  const imageIsLossless = mediaKind === 'image' && effectiveImageMime === 'image/png';
  const showActualLossless =
    metrics?.isLossless !== undefined ? metrics.isLossless : imageIsLossless;

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <CardTitle className="text-base">{title}</CardTitle>
            <CardDescription>
              Configure output container, encoder, and quality tier. Lossy and lossless outputs are labeled accurately.
            </CardDescription>
          </div>
          {showActualLossless ? (
            <Badge variant="success">
              <CheckCircle2 className="h-3 w-3" />
              Lossless Output
            </Badge>
          ) : (
            <Badge variant="warning">
              <Info className="h-3 w-3" />
              Lossy Perceptual Output
            </Badge>
          )}
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {/* Format / Codec selector */}
        {mediaKind === 'image' && onImageFormatChange && (
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#9999AA]">
              Image Export Format
            </label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              {IMAGE_FORMAT_OPTIONS.map((opt) => {
                const selected = imageFormat === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onImageFormatChange(opt.id)}
                    className={`min-h-[44px] rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                      selected
                        ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                        : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:border-[#3f3f58] hover:text-[#F8F8FC]'
                    }`}
                  >
                    <span className="block text-xs font-semibold">{opt.label}</span>
                    <span className="block text-[10px] opacity-80">{opt.tag}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {mediaKind === 'video' && onVideoCodecChange && (
          <div className="space-y-2">
            <label className="block text-xs font-medium text-[#9999AA]">
              Video Encoder &amp; Container
            </label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {VIDEO_CODEC_ORDER.map((cid) => {
                const cap = capabilities?.videoCodecs[cid];
                const supported = cap ? cap.supported : true;
                const selected = videoCodec === cid;
                const label = cap?.label ?? cid.toUpperCase();
                const containerLabel = cid === 'vp9' ? 'WebM' : 'MP4';
                return (
                  <button
                    key={cid}
                    type="button"
                    disabled={!supported}
                    onClick={() => onVideoCodecChange(cid)}
                    className={`min-h-[44px] rounded-xl border px-3 py-2 text-left transition-all ${
                      !supported
                        ? 'border-[#292938]/60 bg-[#0b0b10] text-[#9999AA]/45 cursor-not-allowed'
                        : selected
                          ? 'border-[#6D7CFF] bg-[#6D7CFF]/15 text-[#F8F8FC] cursor-pointer'
                          : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:border-[#3f3f58] hover:text-[#F8F8FC] cursor-pointer'
                    }`}
                  >
                    <span className="flex items-center justify-between text-xs font-semibold">
                      {label}
                      <span className="font-mono text-[10px] opacity-80">{containerLabel}</span>
                    </span>
                    <span className="mt-0.5 block text-[10px]">
                      {supported ? (cap?.supportsQuantizer ? 'CQP / VBR ready' : 'VBR ready') : 'Unsupported'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Quality Presets */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-medium text-[#9999AA]">
              Quality Preset
            </label>
            {qualityTierLockedByTargetSize && (
              <span className="text-[11px] text-[#C3CAFF]">
                Overridden by Target Size mode
              </span>
            )}
          </div>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            {(['maximum', 'high', 'balanced', 'small-file'] as ExportQualityTier[]).map((tierId) => {
              const tier = EXPORT_QUALITY_TIERS[tierId];
              const active = qualityTier === tierId && !qualityTierLockedByTargetSize;
              return (
                <button
                  key={tierId}
                  type="button"
                  onClick={() => onQualityTierChange(tierId)}
                  className={`min-h-[44px] rounded-xl border px-3 py-2 text-left transition-all cursor-pointer ${
                    active
                      ? 'border-[#8B5CF6] bg-[#8B5CF6]/15 text-[#F8F8FC]'
                      : 'border-[#292938] bg-[#0e0e15] text-[#9999AA] hover:border-[#3f3f58] hover:text-[#F8F8FC]'
                  }`}
                >
                  <span className="block text-xs font-semibold">{tier.label}</span>
                  <span className="mt-0.5 block line-clamp-1 text-[10px] opacity-80">
                    {mediaKind === 'image'
                      ? effectiveImageMime === 'image/png'
                        ? 'Lossless PNG'
                        : `Q ${tier.imageQuality}`
                      : `CRF/Q ~${tier.videoQuantizer}`}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {extraControls}

        {/* Shared File Size, Dimension & Timing Summary */}
        {metrics && (
          <div className="grid grid-cols-2 gap-2.5 border-t border-[#292938] pt-3 sm:grid-cols-3 lg:grid-cols-6">
            <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
              <span className="block text-[10px] uppercase tracking-wider text-[#9999AA]">
                Original Size
              </span>
              <span className="font-mono text-xs font-medium text-[#F8F8FC]">
                {metrics.originalSizeBytes !== undefined
                  ? formatBytes(metrics.originalSizeBytes)
                  : '—'}
              </span>
            </div>

            <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
              <span className="block text-[10px] uppercase tracking-wider text-[#9999AA]">
                Estimated Output
              </span>
              <span className="font-mono text-xs font-medium text-[#C3CAFF]">
                {metrics.estimatedOutputSizeLabel || '—'}
              </span>
            </div>

            <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
              <span className="block text-[10px] uppercase tracking-wider text-[#9999AA]">
                Actual Output
              </span>
              <span className="font-mono text-xs font-medium text-emerald-300">
                {metrics.actualOutputSizeBytes !== undefined
                  ? formatBytes(metrics.actualOutputSizeBytes)
                  : 'Pending'}
              </span>
            </div>

            <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
              <span className="block text-[10px] uppercase tracking-wider text-[#9999AA]">
                Original Dims
              </span>
              <span className="font-mono text-xs font-medium text-[#F8F8FC]">
                {metrics.originalDimensions || '—'}
              </span>
            </div>

            <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
              <span className="block text-[10px] uppercase tracking-wider text-[#9999AA]">
                Output Dims
              </span>
              <span className="font-mono text-xs font-medium text-[#D8C7FF]">
                {metrics.outputDimensions || metrics.originalDimensions || '—'}
              </span>
            </div>

            <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
              <span className="block text-[10px] uppercase tracking-wider text-[#9999AA]">
                Processing Time
              </span>
              <span className="font-mono text-xs font-medium text-[#F8F8FC]">
                {metrics.processingTimeMs !== undefined
                  ? metrics.processingTimeMs >= 1000
                    ? `${(metrics.processingTimeMs / 1000).toFixed(2)}s`
                    : `${Math.round(metrics.processingTimeMs)}ms`
                  : '—'}
              </span>
            </div>
          </div>
        )}

        {mediaKind === 'video' &&
          capabilities &&
          capabilities.hasWebCodecs &&
          !capabilities.videoCodecs[videoCodec]?.supported && (
            <div className="flex items-start gap-2 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>
                The selected encoder ({videoCodec.toUpperCase()}) is not exposed by this browser. Switch to an enabled codec such as H.264 or VP9.
              </span>
            </div>
          )}

        {mediaKind === 'image' && effectiveImageMime === 'image/png' && (
          <p className="flex items-center gap-1.5 text-[11px] text-emerald-300/90">
            <ShieldCheck className="h-3.5 w-3.5" />
            PNG exports preserve full alpha transparency and uncompressed pixel fidelity.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
