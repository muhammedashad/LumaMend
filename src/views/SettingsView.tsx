import * as React from 'react';
import {
  CheckCircle2,
  Cpu,
  HardDrive,
  Lock,
  RotateCcw,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import { canEncodeVideo } from 'mediabunny';
import { THIRD_PARTY_LICENSES } from '@/engine/modelLicenses';
import { PROFILE_LIST, WATERMARK_REGISTRY_LIST } from '@/engine/profiles';
import type { ImageExportFormat } from '@/engine/imagePipeline';
import type {
  BackgroundSurfaceType,
  ColorBlendingSpace,
  ReconstructionQualityMode,
  WatermarkVariantId,
} from '@/engine/types';
import {
  DEFAULT_PREFERENCES,
  clearRecentHistory,
  type LumaMendPreferences,
  type VideoContainerPreference,
  type VideoQualityPreference,
} from '@/lib/storage';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Slider } from '@/components/ui/slider';
import { Switch } from '@/components/ui/switch';

interface SettingsViewProps {
  preferences: LumaMendPreferences;
  onUpdatePreferences: (next: LumaMendPreferences) => void;
  onHistoryCleared: () => void;
}

interface CapabilityRow {
  label: string;
  supported: boolean;
  detail: string;
}

export function SettingsView({
  preferences,
  onUpdatePreferences,
  onHistoryCleared,
}: SettingsViewProps) {
  const [capabilities, setCapabilities] = React.useState<CapabilityRow[]>([]);
  const [clearedNotice, setClearedNotice] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    const probeCapabilities = async () => {
      const hasWebCodecs =
        typeof VideoDecoder !== 'undefined' && typeof VideoEncoder !== 'undefined';
      const hasOffscreen = typeof OffscreenCanvas !== 'undefined';
      const hasWorkers = typeof Worker !== 'undefined';
      const hasCompression = typeof CompressionStream !== 'undefined';
      const hasIdb = typeof indexedDB !== 'undefined';
      const gpuNav = navigator as Navigator & {
        gpu?: { requestAdapter?: () => Promise<unknown | null> };
      };
      const webGpuOk = await (async () => {
        try {
          return Boolean(gpuNav.gpu && (await gpuNav.gpu.requestAdapter?.()));
        } catch {
          return false;
        }
      })();

      const probeCodec = async (codec: 'avc' | 'vp9' | 'hevc' | 'av1') => {
        if (!hasWebCodecs) return false;
        try {
          return await canEncodeVideo(codec, {
            width: 1280,
            height: 720,
            bitrate: 10_000_000,
            frameRate: 30,
          });
        } catch {
          return false;
        }
      };

      const [avcOk, vp9Ok, hevcOk, av1Ok] = await Promise.all([
        probeCodec('avc'),
        probeCodec('vp9'),
        probeCodec('hevc'),
        probeCodec('av1'),
      ]);

      if (!active) return;
      setCapabilities([
        {
          label: 'WebCodecs VideoDecoder / VideoEncoder',
          supported: hasWebCodecs,
          detail: hasWebCodecs
            ? 'Hardware-accelerated frame pipeline ready'
            : 'Missing — use modern Chromium / Edge / Chrome desktop',
        },
        {
          label: 'H.264 (AVC) MP4 Encoding',
          supported: avcOk,
          detail: avcOk ? 'Supported at 720p/1080p+' : 'Unavailable in this browser',
        },
        {
          label: 'VP9 WebM/MP4 Encoding',
          supported: vp9Ok,
          detail: vp9Ok ? 'Supported' : 'Unavailable in this browser',
        },
        {
          label: 'HEVC (H.265) / AV1 Encoding',
          supported: hevcOk || av1Ok,
          detail: `HEVC: ${hevcOk ? 'Yes' : 'No'} · AV1: ${av1Ok ? 'Yes' : 'No'}`,
        },
        {
          label: 'OffscreenCanvas & Web Workers',
          supported: hasOffscreen && hasWorkers,
          detail:
            hasOffscreen && hasWorkers
              ? 'Available for off-thread frame processing'
              : 'Falling back to main-thread canvas',
        },
        {
          label: 'CompressionStream (ICC PNG Deflate)',
          supported: hasCompression,
          detail: hasCompression
            ? 'Available for JPEG/WebP → PNG ICC embedding'
            : 'Direct PNG chunk copy only',
        },
        {
          label: 'WebGPU Neural LaMa Inpainting Engine',
          supported: webGpuOk,
          detail: webGpuOk
            ? 'Hardware WebGPU adapter ready for ONNX LaMa inference'
            : 'Using deterministic WASM CPU ONNX fallback',
        },
        {
          label: 'IndexedDB Local Preferences',
          supported: hasIdb,
          detail: hasIdb
            ? 'Available locally (zero server sync)'
            : 'Unavailable in current privacy mode',
        },
      ]);
    };
    void probeCapabilities();
    return () => {
      active = false;
    };
  }, []);

  const handleClearHistory = async () => {
    await clearRecentHistory();
    onHistoryCleared();
    setClearedNotice(true);
    window.setTimeout(() => setClearedNotice(false), 2500);
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-[#F8F8FC]">
          Settings &amp; Studio Diagnostics
        </h1>
        <p className="text-sm text-[#9999AA]">
          Configure reconstruction defaults, export profiles, local privacy storage, and verify browser WebCodecs support.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2 min-w-0">
        {/* Processing Preferences */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Cpu className="h-4 w-4 text-[#8B5CF6]" />
              Processing Preferences
            </CardTitle>
            <CardDescription>
              Default parameters loaded when opening new images or videos.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#9999AA]">
                Default Watermark Detection Mode
              </label>
              <Select
                value={preferences.defaultVariant}
                onValueChange={(v) =>
                  onUpdatePreferences({
                    ...preferences,
                    defaultVariant: v as WatermarkVariantId,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="auto">
                    Auto-Detect Supported Variants (Recommended)
                  </SelectItem>
                  {PROFILE_LIST.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#9999AA]">
                Reverse-Alpha Color Space
              </label>
              <Select
                value={preferences.defaultBlendingSpace}
                onValueChange={(v) =>
                  onUpdatePreferences({
                    ...preferences,
                    defaultBlendingSpace: v as ColorBlendingSpace,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="srgb">
                    sRGB Gamma-Encoded (Standard Digital Compositing)
                  </SelectItem>
                  <SelectItem value="linear">
                    Linear Light (Physical EOTF / OETF)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <div className="flex justify-between text-xs">
                <span className="text-[#9999AA]">
                  Default Codec Edge De-ringing
                </span>
                <span className="font-mono text-[#F8F8FC]">
                  {Math.round(preferences.defaultEdgeDeringing * 100)}%
                </span>
              </div>
              <Slider
                min={0}
                max={1}
                step={0.05}
                value={[preferences.defaultEdgeDeringing]}
                onValueChange={([v]) =>
                  onUpdatePreferences({
                    ...preferences,
                    defaultEdgeDeringing: Number(v.toFixed(2)),
                  })
                }
              />
              <p className="text-[11px] text-[#9999AA]">
                Keep at 0% for exact mathematical reconstruction on clean PNGs; slight values help clean H.264 ringing along watermark edges.
              </p>
            </div>

            <div className="space-y-1.5 border-t border-[#292938] pt-3">
              <label className="text-xs font-medium text-[#9999AA]">
                Default V2 Reconstruction Quality
              </label>
              <Select
                value={preferences.defaultReconstructionQuality}
                onValueChange={(v) =>
                  onUpdatePreferences({
                    ...preferences,
                    defaultReconstructionQuality: v as ReconstructionQualityMode,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="standard">Standard (Fast Mathematical + Exemplar)</SelectItem>
                  <SelectItem value="high">High (LaMa ONNX + Harmonizer + Optical Flow)</SelectItem>
                  <SelectItem value="maximum">Maximum (Dense LaMa + Wide Safety Mask)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9999AA]">Default Edge Removal</span>
                  <span className="font-mono text-[#F8F8FC]">{preferences.defaultEdgeRemoval}%</span>
                </div>
                <Slider
                  min={0}
                  max={100}
                  step={5}
                  value={[preferences.defaultEdgeRemoval]}
                  onValueChange={([v]) =>
                    onUpdatePreferences({ ...preferences, defaultEdgeRemoval: v })
                  }
                />
              </div>
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9999AA]">Texture Matching</span>
                  <span className="font-mono text-[#F8F8FC]">{preferences.defaultTextureMatching}%</span>
                </div>
                <Slider
                  min={0}
                  max={100}
                  step={5}
                  value={[preferences.defaultTextureMatching]}
                  onValueChange={([v]) =>
                    onUpdatePreferences({ ...preferences, defaultTextureMatching: v })
                  }
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="flex justify-between text-xs">
                  <span className="text-[#9999AA]">Default Mask Expansion</span>
                  <span className="font-mono text-[#F8F8FC]">+{preferences.defaultMaskExpansion} px</span>
                </div>
                <Slider
                  min={0}
                  max={6}
                  step={1}
                  value={[preferences.defaultMaskExpansion]}
                  onValueChange={([v]) =>
                    onUpdatePreferences({ ...preferences, defaultMaskExpansion: v })
                  }
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-[#9999AA]">
                  Default Surface Type
                </label>
                <Select
                  value={preferences.defaultBackgroundType}
                  onValueChange={(v) =>
                    onUpdatePreferences({
                      ...preferences,
                      defaultBackgroundType: v as BackgroundSurfaceType,
                    })
                  }
                >
                  <SelectTrigger className="h-8">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">Auto Classify</SelectItem>
                    <SelectItem value="water">Water / Pool</SelectItem>
                    <SelectItem value="sand">Sand / Ground</SelectItem>
                    <SelectItem value="sky">Sky / Smooth</SelectItem>
                    <SelectItem value="architecture">Architecture / Line</SelectItem>
                    <SelectItem value="general">General Natural</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Export Quality */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <ShieldCheck className="h-4 w-4 text-[#6D7CFF]" />
              Export Quality Defaults
            </CardTitle>
            <CardDescription>
              LUMAMEND never silently reduces resolution, frame rate, or bitrate.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#9999AA]">
                Image Export Format
              </label>
              <Select
                value={preferences.defaultImageFormat}
                onValueChange={(v) =>
                  onUpdatePreferences({
                    ...preferences,
                    defaultImageFormat: v as ImageExportFormat,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="image/png">
                    Lossless PNG (Preserves ICC &amp; Exact Pixels)
                  </SelectItem>
                  <SelectItem value="image/webp">
                    WebP High Quality
                  </SelectItem>
                  <SelectItem value="image/jpeg">
                    JPEG 98% Quality (Lossy)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#9999AA]">
                Video Encoding Strategy
              </label>
              <Select
                value={preferences.videoQualityPreference}
                onValueChange={(v) =>
                  onUpdatePreferences({
                    ...preferences,
                    videoQualityPreference: v as VideoQualityPreference,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="lossless-if-supported">
                    Attempt Lossless if Supported (Verify Post-Export)
                  </SelectItem>
                  <SelectItem value="visually-lossless-high">
                    Visually Lossless High-Bitrate Master (≥1.4× Source)
                  </SelectItem>
                  <SelectItem value="match-source">
                    Match Source Bitrate (High-Quality Floor)
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-[#9999AA]">
                Video Container Preference
              </label>
              <Select
                value={preferences.videoContainerPreference}
                onValueChange={(v) =>
                  onUpdatePreferences({
                    ...preferences,
                    videoContainerPreference: v as VideoContainerPreference,
                  })
                }
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="preserve-or-mp4">
                    Preserve Source Container (MP4 / MOV / WebM)
                  </SelectItem>
                  <SelectItem value="mp4">Always Export MP4</SelectItem>
                  <SelectItem value="webm">Always Export WebM</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#292938] bg-[#0d0d14] px-3.5 py-2.5 text-xs">
              <div>
                <p className="font-medium text-[#F8F8FC]">
                  Direct Audio Stream Copy (Passthrough)
                </p>
                <p className="text-[11px] text-[#9999AA]">
                  Copy audio packets byte-for-byte without re-encoding whenever container supports it.
                </p>
              </div>
              <Switch
                checked={preferences.preserveAudioPassthrough}
                onCheckedChange={(checked) =>
                  onUpdatePreferences({
                    ...preferences,
                    preserveAudioPassthrough: checked,
                  })
                }
              />
            </div>
          </CardContent>
        </Card>

        {/* Privacy & Local Storage */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <Lock className="h-4 w-4 text-emerald-400" />
              Privacy &amp; Local Storage
            </CardTitle>
            <CardDescription>
              Zero server uploads, zero accounts, zero tracking, zero ads or credits.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4 text-xs text-[#9999AA]">
            <ul className="space-y-2 rounded-xl border border-[#292938] bg-[#0d0d14] p-3.5">
              <li className="flex items-center gap-2 text-[#F8F8FC]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                All decoding, alpha unblending, and encoding execute in browser memory.
              </li>
              <li className="flex items-center gap-2 text-[#F8F8FC]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                Original files remain completely untouched on disk.
              </li>
              <li className="flex items-center gap-2 text-[#F8F8FC]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                Invisible SynthID &amp; provenance signals are preserved untouched.
              </li>
            </ul>

            <div className="flex items-center justify-between gap-3 rounded-xl border border-[#292938] bg-[#0d0d14] px-3.5 py-2.5">
              <div>
                <p className="font-medium text-[#F8F8FC]">
                  Save Local Recent Metadata History (Opt-In)
                </p>
                <p className="text-[11px] text-[#9999AA]">
                  Off by default. Stores only filenames and dimensions in IndexedDB — never file blobs.
                </p>
              </div>
              <Switch
                checked={preferences.saveRecentHistory}
                onCheckedChange={(checked) =>
                  onUpdatePreferences({
                    ...preferences,
                    saveRecentHistory: checked,
                  })
                }
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleClearHistory}
              >
                <Trash2 className="h-3.5 w-3.5" />
                Clear Local History
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => onUpdatePreferences(DEFAULT_PREFERENCES)}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Defaults
              </Button>
              {clearedNotice && (
                <Badge variant="success">Local history cleared</Badge>
              )}
            </div>
          </CardContent>
        </Card>

        {/* Browser Compatibility Diagnostics */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-base">
              <HardDrive className="h-4 w-4 text-[#8B5CF6]" />
              Browser Compatibility Diagnostics
            </CardTitle>
            <CardDescription>
              Live capability probe of your current browser environment.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2.5">
            {capabilities.map((cap) => (
              <div
                key={cap.label}
                className="flex items-center justify-between gap-3 rounded-xl border border-[#292938] bg-[#0d0d14] px-3.5 py-2.5 text-xs"
              >
                <div>
                  <p className="font-medium text-[#F8F8FC]">{cap.label}</p>
                  <p className="text-[11px] text-[#9999AA]">{cap.detail}</p>
                </div>
                {cap.supported ? (
                  <Badge variant="success">
                    <CheckCircle2 className="h-3 w-3" />
                    Ready
                  </Badge>
                ) : (
                  <Badge variant="warning">
                    <XCircle className="h-3 w-3" />
                    Limited
                  </Badge>
                )}
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      {/* Model, Runtime & Codec License Provenance */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            AI Models, Runtimes &amp; Codec Licenses
          </CardTitle>
          <CardDescription>
            Every model weight, runtime, and encoder integrated into LumaMend runs locally with verified permissive open-source licensing.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#292938] text-[#9999AA]">
                <th className="py-2 pr-3 font-medium">Component</th>
                <th className="py-2 pr-3 font-medium">Author / Source</th>
                <th className="py-2 pr-3 font-medium">License</th>
                <th className="py-2 font-medium">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292938]/60">
              {THIRD_PARTY_LICENSES.map((entry) => (
                <tr key={entry.id}>
                  <td className="py-2 pr-3 font-medium text-[#F8F8FC]">{entry.name}</td>
                  <td className="py-2 pr-3 text-[#9999AA]">{entry.authorOrOrg}</td>
                  <td className="py-2 pr-3">
                    <Badge variant="success">{entry.license}</Badge>
                  </td>
                  <td className="py-2 text-[#9999AA]">{entry.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
      {/* Central Watermark Registry & Provenance Guardrails */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldCheck className="h-4 w-4 text-[#8B5CF6]" />
            Watermark Detection Registry &amp; Safety Policies
          </CardTitle>
          <CardDescription>
            Dedicated geometric and alpha-matte profiles for visible marks. Low-confidence images pause auto-erasure for manual mask confirmation; SynthID and C2PA provenance metadata are never stripped or forged.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-[#292938] text-[#9999AA]">
                <th className="py-2 pr-3 font-medium">Profile</th>
                <th className="py-2 pr-3 font-medium">Placement</th>
                <th className="py-2 pr-3 font-medium">Detection Method</th>
                <th className="py-2 font-medium">Low-Confidence Guard</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#292938]/60">
              {WATERMARK_REGISTRY_LIST.map((item) => (
                <tr key={item.profileId}>
                  <td className="py-2 pr-3 font-medium text-[#F8F8FC]">{item.profileName}</td>
                  <td className="py-2 pr-3 text-[#9999AA]">
                    {item.supportedMedia} ({item.expectedSizeRange})
                  </td>
                  <td className="py-2 pr-3 text-[#9999AA]">{item.detectionMethod}</td>
                  <td className="py-2">
                    <Badge variant="secondary">{item.confidenceThreshold.toFixed(2)} min</Badge>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>
    </div>
  );
}
