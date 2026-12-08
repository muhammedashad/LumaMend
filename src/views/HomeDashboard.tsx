import {
  ArrowRight,
  ArrowLeftRight,
  CheckCircle2,
  Clock,
  Crop,
  FileImage,
  FileVideo,
  Film,
  Layers,
  Lock,
  Minimize2,
  Music,
  Scissors,
  ShieldCheck,
  Sparkles,
  Wand2,
} from 'lucide-react';
import { validateImageFile } from '@/engine/imagePipeline';
import { validateVideoFile } from '@/engine/videoPipeline';
import { PUBLIC_DOC_ROUTE_IDS, ROUTE_MAP, type AppRouteId } from '@/seo/routes';
import type { RecentJobEntry } from '@/lib/storage';
import { formatBytes } from '@/lib/utils';
import { Dropzone } from '@/components/studio/Dropzone';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export type NavPage = 'home' | 'image' | 'video' | 'batch' | 'settings';

interface HomeDashboardProps {
  recentJobs: RecentJobEntry[];
  onNavigate: (page: AppRouteId) => void;
  onRouteFiles: (files: File[]) => void;
}

const STUDIO_WORKSPACES: Array<{
  id: AppRouteId;
  category: string;
  title: string;
  desc: string;
  icon: typeof Sparkles;
  accent: string;
  badge: string;
  actions: Array<{ id: AppRouteId; label: string }>;
}> = [
  {
    id: 'image-converter',
    category: 'IMAGE STUDIO',
    title: 'Image Studio',
    desc: 'Convert PNG, JPG, WebP, AVIF, GIF, TIFF, and SVG, resize/crop/rotate, compress, inspect EXIF, or clean watermarks.',
    icon: FileImage,
    accent: 'text-[#8B5CF6]',
    badge: 'Lossless + AI',
    actions: [
      { id: 'image-converter', label: 'Image Converter' },
      { id: 'image-resizer', label: 'Resizer & Crop' },
      { id: 'image-compressor', label: 'Image Compressor' },
      { id: 'image-upscaler', label: 'AI Upscaler' },
      { id: 'image', label: 'Image Cleaner' },
    ],
  },
  {
    id: 'video-converter',
    category: 'VIDEO STUDIO',
    title: 'Video Studio',
    desc: 'Convert MP4, MOV, WebM, MKV, trim timelines, change playback speed, merge clips, create GIFs, upscale with WebGPU, or clean frames.',
    icon: FileVideo,
    accent: 'text-[#6D7CFF]',
    badge: 'WebCodecs',
    actions: [
      { id: 'video-converter', label: 'Video Converter' },
      { id: 'video-cutter', label: 'Cutter & Speed' },
      { id: 'video-merger', label: 'Video Merger' },
      { id: 'video-to-gif', label: 'Video to GIF' },
      { id: 'video-upscaler', label: 'AI Video Upscaler' },
      { id: 'video', label: 'Video Cleaner' },
    ],
  },
  {
    id: 'audio-converter',
    category: 'AUDIO STUDIO',
    title: 'Audio Studio',
    desc: 'Convert MP3, WAV, M4A, OGG & FLAC, compress voice/music, normalize volume, merge tracks, or transcribe speech with Whisper.',
    icon: Music,
    accent: 'text-emerald-400',
    badge: 'MP3 / Whisper',
    actions: [
      { id: 'audio-converter', label: 'Audio Converter' },
      { id: 'audio-compressor', label: 'Audio Compressor' },
      { id: 'video-to-mp3', label: 'Audio Extractor' },
      { id: 'speech-to-text', label: 'Speech to Text' },
    ],
  },
  {
    id: 'format-converter',
    category: 'UNIVERSAL & PDF',
    title: 'Format Converter & PDF',
    desc: 'Universal image/video/audio format converter plus browser Image-to-PDF and PDF-to-Images conversion.',
    icon: ArrowLeftRight,
    accent: 'text-[#D8C7FF]',
    badge: 'All Media + PDF',
    actions: [
      { id: 'format-converter', label: 'Format Converter' },
      { id: 'pdf-tools', label: 'PDF Tools' },
      { id: 'metadata-viewer', label: 'EXIF & Codec Inspector' },
    ],
  },
  {
    id: 'ai-image-enhancer',
    category: 'AI LAB',
    title: 'AI Lab & Restoration',
    desc: 'Remove backgrounds, clean objects with LaMa brush, extract OCR text, estimate depth, or upscale 2×/4× on WebGPU.',
    icon: Wand2,
    accent: 'text-[#8B5CF6]',
    badge: 'WebGPU / ONNX',
    actions: [
      { id: 'background-remover', label: 'Background Remover' },
      { id: 'ai-image-enhancer', label: 'AI Enhancer' },
      { id: 'object-cleanup', label: 'Object Cleanup' },
      { id: 'ocr', label: 'OCR Text' },
      { id: 'ai-lab', label: 'Depth & Segments' },
      { id: 'upscale-compress', label: 'Upscale + Compress' },
    ],
  },
  {
    id: 'batch-processor',
    category: 'BATCH & UTILITIES',
    title: 'Batch Processing Queues',
    desc: 'Queue mixed images, videos, and audio with sequential memory protection, naming rules, retry support, and ZIP archives.',
    icon: Layers,
    accent: 'text-[#C3CAFF]',
    badge: 'ZIP Export',
    actions: [
      { id: 'batch-processor', label: 'Batch Processor' },
      { id: 'batch', label: 'Batch Cleanup' },
      { id: 'metadata-viewer', label: 'Metadata Viewer' },
    ],
  },
];

export function HomeDashboard({
  recentJobs,
  onNavigate,
  onRouteFiles,
}: HomeDashboardProps) {
  return (
    <div className="space-y-8">
      {/* Hero */}
      <section className="relative overflow-hidden rounded-3xl border border-[#292938] bg-[#12121A]/90 p-7 sm:p-10">
        <div className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-[#8B5CF6]/15 blur-3xl" />
        <div className="pointer-events-none absolute -bottom-24 right-28 h-72 w-72 rounded-full bg-[#6D7CFF]/12 blur-3xl" />

        <div className="relative max-w-3xl space-y-5">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="default">
              <Sparkles className="h-3 w-3" />
              LUMAMEND STUDIO · Everything Your Media Needs. In One Place.
            </Badge>
            <Badge variant="secondary">
              <Lock className="h-3 w-3 text-emerald-400" />
              100% Browser-Based · No Uploads or Subscriptions
            </Badge>
          </div>

          <div className="space-y-2.5">
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC] sm:text-4xl lg:text-[42px] lg:leading-[1.12]">
              Free Online Image, Video &amp; Audio Tools
            </h1>
            <p className="max-w-2xl text-base text-[#9999AA] sm:text-lg">
              Convert, compress, resize and enhance your media with free browser-based image, video and audio tools.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button size="lg" onClick={() => onNavigate('format-converter')}>
              <ArrowLeftRight className="h-4 w-4" />
              Universal Format Converter
              <ArrowRight className="h-4 w-4" />
            </Button>
            <Button variant="secondary" size="lg" onClick={() => onNavigate('video')}>
              <FileVideo className="h-4 w-4 text-[#6D7CFF]" />
              Open Video Cleaner
            </Button>
            <Button variant="outline" size="lg" onClick={() => onNavigate('image')}>
              <FileImage className="h-4 w-4 text-[#8B5CF6]" />
              Open Image Cleaner
            </Button>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-2 pt-2 text-xs text-[#9999AA]">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              No credits or registration
            </span>
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              No default server uploads
            </span>
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Direct stream copy &amp; WebCodecs
            </span>
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              On-demand WebGPU / WASM AI
            </span>
          </div>
        </div>
      </section>

      {/* Six Organized Workspaces */}
      <section aria-label="Studio Workspaces" className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {STUDIO_WORKSPACES.map((ws) => {
          const Icon = ws.icon;
          return (
            <Card key={ws.title} className="flex flex-col justify-between border-[#292938] bg-[#12121A]/90">
              <CardHeader className="pb-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#292938] bg-[#191924]">
                    <Icon className={`h-5 w-5 ${ws.accent}`} />
                  </div>
                  <Badge variant="secondary" className="text-[10px]">
                    {ws.badge}
                  </Badge>
                </div>
                <CardTitle className="text-base">{ws.title}</CardTitle>
                <CardDescription className="text-xs leading-relaxed">{ws.desc}</CardDescription>
              </CardHeader>
              <CardContent className="flex flex-wrap gap-1.5 pt-0">
                {ws.actions.map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => onNavigate(act.id)}
                    className="min-h-[36px] rounded-lg border border-[#292938] bg-[#0d0d14] px-2.5 py-1 text-[11px] font-medium text-[#D8C7FF] transition-colors hover:border-[#8B5CF6]/60 hover:bg-[#191924] cursor-pointer"
                  >
                    {act.label}
                  </button>
                ))}
              </CardContent>
            </Card>
          );
        })}
      </section>

      {/* Quick Action Strip */}
      <section aria-label="Quick Studio Shortcuts" className="grid gap-3 grid-cols-2 sm:grid-cols-4">
        {[
          { id: 'image-resizer' as AppRouteId, label: 'Resize & Crop', icon: Crop },
          { id: 'video-cutter' as AppRouteId, label: 'Trim & Extract', icon: Scissors },
          { id: 'video-to-gif' as AppRouteId, label: 'Video to GIF', icon: Film },
          { id: 'image-compressor' as AppRouteId, label: 'Smart Compress', icon: Minimize2 },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onNavigate(item.id)}
              className="flex min-h-[48px] items-center justify-between rounded-2xl border border-[#292938] bg-[#12121A]/85 px-4 py-3 text-left text-sm font-medium text-[#F8F8FC] transition-colors hover:border-[#8B5CF6]/55 hover:bg-[#191924] cursor-pointer"
            >
              <span className="flex items-center gap-2.5">
                <Icon className="h-4 w-4 text-[#8B5CF6]" />
                {item.label}
              </span>
              <ArrowRight className="h-3.5 w-3.5 text-[#9999AA]" />
            </button>
          );
        })}
      </section>

      {/* Universal Smart Dropzone */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[#9999AA]">
            Quick Upload Workspace
          </h2>
          <span className="text-xs text-[#9999AA]">
            Auto-routes watermark cleanup or mixed batches
          </span>
        </div>

        <Dropzone
          accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm"
          multiple
          title="Drop images or videos anywhere here to start"
          subtitle="Single video opens Video Cleaner, images open Image Cleaner, and mixed media opens Batch Cleanup — or launch Format Converter above."
          formatsLabel="PNG · JPG · JPEG · WEBP · MP4 · MOV · WEBM"
          onFilesSelected={(files) => {
            const validImgCount = files.filter((f) => validateImageFile(f).valid).length;
            const validVidCount = files.filter((f) => validateVideoFile(f).valid).length;
            if (validImgCount > 0 || validVidCount > 0) {
              onRouteFiles(files);
            } else {
              onNavigate('format-converter');
            }
          }}
        />
      </section>

      {/* Recent Processing Section */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-[#9999AA]">
            <Clock className="h-3.5 w-3.5" />
            Recent Processing Activity
          </h2>
          <Badge variant="secondary" className="text-[11px]">
            <ShieldCheck className="h-3 w-3 text-emerald-400" />
            Session-Only by Default
          </Badge>
        </div>

        {recentJobs.length === 0 ? (
          <Card>
            <CardContent className="flex flex-col items-center justify-center py-8 text-center text-xs text-[#9999AA]">
              <p className="font-medium text-[#F8F8FC]">
                No processed media in this session yet
              </p>
              <p className="mt-1 max-w-md">
                Open any workspace above — Format Converter, Image/Video Converter, Resizer, GIF Maker, Compressor, AI Upscaler, or Watermark Cleaner.
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {recentJobs.slice(0, 6).map((entry) => (
              <Card key={entry.id}>
                <CardContent className="flex items-center justify-between gap-3 p-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[#292938] bg-[#191924]">
                      {entry.mediaKind === 'video' ? (
                        <FileVideo className="h-4 w-4 text-[#6D7CFF]" />
                      ) : (
                        <FileImage className="h-4 w-4 text-[#8B5CF6]" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[#F8F8FC]">
                        {entry.outputFilename}
                      </p>
                      <p className="truncate font-mono text-[11px] text-[#9999AA]">
                        {entry.dimensions} · {entry.variantName} · {formatBytes(entry.sizeBytes)}
                      </p>
                    </div>
                  </div>
                  <Badge variant="success" className="shrink-0 text-[10px]">
                    {entry.qualityStatus}
                  </Badge>
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {/* Public Documentation & Guides */}
      <section aria-label="Guides and Studio Documentation" className="space-y-3 border-t border-[#292938] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#9999AA]">
              Guides &amp; Architecture Documentation
            </h2>
            <p className="text-xs text-[#9999AA]">
              Technical details on LumaMend Studio local codecs, privacy guarantees, and reconstruction architecture.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <a
              href="/gemini-watermark-cleanup"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('gemini-watermark-cleanup');
              }}
              className="text-[#D8C7FF] hover:underline"
            >
              /gemini-watermark-cleanup
            </a>
            <span className="text-[#292938]">·</span>
            <a
              href="/google-flow-cleanup"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('google-flow-cleanup');
              }}
              className="text-[#D8C7FF] hover:underline"
            >
              /google-flow-cleanup
            </a>
            <span className="text-[#292938]">·</span>
            <a
              href="/format-converter"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('format-converter');
              }}
              className="text-[#D8C7FF] hover:underline"
            >
              /format-converter
            </a>
            <span className="text-[#292938]">·</span>
            <a
              href="/image-cleaner"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('image');
              }}
              className="text-[#D8C7FF] hover:underline"
            >
              /image-cleaner
            </a>
            <span className="text-[#292938]">·</span>
            <a
              href="/video-cleaner"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('video');
              }}
              className="text-[#C3CAFF] hover:underline"
            >
              /video-cleaner
            </a>
          </div>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {PUBLIC_DOC_ROUTE_IDS.map((docId) => {
            const meta = ROUTE_MAP[docId];
            return (
              <a
                key={docId}
                href={meta.path}
                onClick={(e) => {
                  e.preventDefault();
                  onNavigate(docId);
                }}
                className="group rounded-xl border border-[#292938] bg-[#12121A]/80 p-3.5 transition-colors hover:border-[#8B5CF6]/55 hover:bg-[#191924]"
              >
                <span className="block text-sm font-semibold text-[#F8F8FC] group-hover:text-[#D8C7FF]">
                  {meta.navLabel}
                </span>
                <span className="mt-1 block line-clamp-2 text-[11px] leading-relaxed text-[#9999AA]">
                  {meta.description}
                </span>
              </a>
            );
          })}
        </div>
      </section>
    </div>
  );
}
