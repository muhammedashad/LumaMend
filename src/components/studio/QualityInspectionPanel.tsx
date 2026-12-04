import { AlertTriangle, CheckCircle2, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatBytes, formatDuration } from '@/lib/utils';
import type { ImageInspectionReport } from '@/engine/imagePipeline';
import type { VideoInspectionComparison } from '@/engine/videoPipeline';

interface QualityInspectionPanelProps {
  imageReport?: ImageInspectionReport;
  videoReport?: VideoInspectionComparison;
}

interface ComparisonRow {
  label: string;
  original: string;
  output: string;
  status: 'match' | 'improved' | 'warn';
}

export function QualityInspectionPanel({
  imageReport,
  videoReport,
}: QualityInspectionPanelProps) {
  if (!imageReport && !videoReport) return null;

  const rows: ComparisonRow[] = [];
  let titleBadge: React.ReactNode = null;
  let warnings: string[] = [];

  if (imageReport) {
    warnings = imageReport.warnings;
    titleBadge = imageReport.isLosslessExport ? (
      <Badge variant="success">
        <CheckCircle2 className="h-3 w-3" />
        Lossless PNG · 100% Outside Pixels Preserved
      </Badge>
    ) : (
      <Badge variant="warning">
        <AlertTriangle className="h-3 w-3" />
        Lossy Export Format ({imageReport.outputFormat.replace('image/', '').toUpperCase()})
      </Badge>
    );

    rows.push(
      {
        label: 'Dimensions',
        original: `${imageReport.originalWidth} × ${imageReport.originalHeight}`,
        output: `${imageReport.outputWidth} × ${imageReport.outputHeight} (${
          imageReport.aspectRatioPreserved ? 'Aspect Exact' : 'Changed'
        })`,
        status: imageReport.dimensionsExactMatch ? 'match' : 'warn',
      },
      {
        label: 'File Format',
        original: imageReport.originalFormat || 'Unknown',
        output: imageReport.isLosslessExport
          ? 'PNG (Lossless)'
          : imageReport.outputFormat.replace('image/', '').toUpperCase(),
        status: imageReport.isLosslessExport ? 'match' : 'warn',
      },
      {
        label: 'File Size',
        original: formatBytes(imageReport.originalSizeBytes),
        output: formatBytes(imageReport.outputSizeBytes),
        status: 'match',
      },
      {
        label: 'Color Profile',
        original: imageReport.colorMetadata.colorSpaceDescription,
        output:
          imageReport.colorMetadata.iccProfilePresent && imageReport.isLosslessExport
            ? `Preserved (${imageReport.colorMetadata.iccProfileName || 'ICC'})`
            : imageReport.colorMetadata.colorSpaceDescription,
        status:
          imageReport.colorMetadata.iccProfilePresent && !imageReport.isLosslessExport
            ? 'warn'
            : 'match',
      },
      {
        label: 'Pixel Integrity',
        original: `${imageReport.reconstruction.totalPixels.toLocaleString()} px`,
        output: `${imageReport.reconstruction.preservedOutsidePixels.toLocaleString()} px bit-exact (${imageReport.reconstruction.modifiedPixels.toLocaleString()} px in ROI)`,
        status: 'match',
      },
      {
        label: 'Boundary Residual',
        original: `${imageReport.reconstruction.preBoundaryEdgeEnergy}`,
        output: `${imageReport.reconstruction.postBoundaryEdgeEnergy} (${imageReport.reconstruction.residualReductionPercent > 0 ? `-${imageReport.reconstruction.residualReductionPercent}%` : 'check'})`,
        status: imageReport.reconstruction.validatedRecovery ? 'improved' : 'warn',
      }
    );
    if (imageReport.reconstruction.methodUsed) {
      rows.push({
        label: 'Hybrid Engine',
        original: imageReport.reconstruction.inferredSurface
          ? `Surface: ${imageReport.reconstruction.inferredSurface}`
          : 'Auto',
        output: imageReport.reconstruction.methodUsed.toUpperCase(),
        status: 'improved',
      });
    }
  } else if (videoReport) {
    warnings = videoReport.warnings;
    titleBadge = videoReport.verifiedLossless ? (
      <Badge variant="success">
        <CheckCircle2 className="h-3 w-3" />
        {videoReport.losslessStatusLabel}
      </Badge>
    ) : (
      <Badge variant="blue">
        <ShieldCheck className="h-3 w-3" />
        {videoReport.losslessStatusLabel}
      </Badge>
    );

    rows.push(
      {
        label: 'Dimensions',
        original: `${videoReport.originalWidth} × ${videoReport.originalHeight}`,
        output: `${videoReport.outputWidth} × ${videoReport.outputHeight} (${
          videoReport.aspectRatioPreserved ? 'Exact Ratio' : 'Altered'
        })`,
        status: videoReport.dimensionsExactMatch ? 'match' : 'warn',
      },
      {
        label: 'Frame Rate',
        original: `${videoReport.originalFps} fps`,
        output: `${videoReport.outputFps} fps · ${videoReport.outputFrameCount} frames (${
          videoReport.monotonicTimestamps ? 'Timestamps OK' : 'Timing Warn'
        })`,
        status:
          Math.abs(videoReport.originalFps - videoReport.outputFps) < 0.25 &&
          videoReport.monotonicTimestamps
            ? 'match'
            : 'warn',
      },
      {
        label: 'Duration',
        original: formatDuration(videoReport.originalDuration),
        output: formatDuration(videoReport.outputDuration),
        status:
          Math.abs(videoReport.originalDuration - videoReport.outputDuration) < 0.25
            ? 'match'
            : 'warn',
      },
      {
        label: 'Container',
        original: videoReport.originalFormat,
        output: videoReport.outputFormat,
        status: 'match',
      },
      {
        label: 'Video Codec',
        original: videoReport.originalVideoCodec,
        output: videoReport.outputVideoCodec,
        status:
          videoReport.originalVideoCodec === videoReport.outputVideoCodec
            ? 'match'
            : 'warn',
      },
      {
        label: 'Bitrate',
        original: `${(videoReport.originalBitrateBps / 1_000_000).toFixed(2)} Mbps`,
        output: `${(videoReport.outputBitrateBps / 1_000_000).toFixed(2)} Mbps`,
        status:
          videoReport.outputBitrateBps >= videoReport.originalBitrateBps * 0.9
            ? 'match'
            : 'warn',
      },
      {
        label: 'Audio Stream',
        original: videoReport.hasAudioOriginal ? 'Present' : 'None',
        output:
          videoReport.hasAudioOriginal && videoReport.audioSyncDeltaSeconds !== null
            ? `${videoReport.audioSummary} (Sync Δ ${videoReport.audioSyncDeltaSeconds}s)`
            : videoReport.audioSummary,
        status:
          !videoReport.hasAudioOriginal ||
          (videoReport.audioStreamCopied && videoReport.audioSynced)
            ? 'match'
            : 'warn',
      },
      {
        label: 'Color Profile',
        original: videoReport.originalColorLabel,
        output: videoReport.outputColorLabel,
        status: 'match',
      }
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-sm">Quality Inspection Verification</CardTitle>
          {titleBadge}
        </div>
      </CardHeader>

      <CardContent className="space-y-3">
        <div className="overflow-x-auto rounded-xl border border-[#292938] bg-[#0d0d14]">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#292938] text-[#9999AA]">
                <th className="px-3.5 py-2 font-medium">Metric</th>
                <th className="px-3.5 py-2 font-medium">Original</th>
                <th className="px-3.5 py-2 font-medium">Cleaned Output</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292938]/70">
              {rows.map((row) => (
                <tr key={row.label} className="hover:bg-[#191924]/40">
                  <td className="px-3.5 py-2 font-medium text-[#9999AA]">
                    {row.label}
                  </td>
                  <td className="px-3.5 py-2 font-mono text-[#F8F8FC]/85">
                    {row.original}
                  </td>
                  <td
                    className={`px-3.5 py-2 font-mono ${
                      row.status === 'warn'
                        ? 'text-amber-300'
                        : row.status === 'improved'
                          ? 'text-emerald-300'
                          : 'text-[#F8F8FC]'
                    }`}
                  >
                    {row.output}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {warnings.length > 0 && (
          <div className="space-y-1.5">
            {warnings.map((w, idx) => (
              <div
                key={idx}
                className="flex items-start gap-2 rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-200"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
                <span>{w}</span>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
