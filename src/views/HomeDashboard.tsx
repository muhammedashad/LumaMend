import {
  ArrowRight,
  CheckCircle2,
  Clock,
  FileImage,
  FileVideo,
  Layers,
  Lock,
  Minimize2,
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
              Reverse-Alpha Mathematical Reconstruction
            </Badge>
            <Badge variant="secondary">
              <Lock className="h-3 w-3 text-emerald-400" />
              100% Client-Side · Free Forever
            </Badge>
          </div>

          <div className="space-y-2.5">
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC] sm:text-4xl lg:text-[42px] lg:leading-[1.12]">
              Restore your media. Keep the quality.
            </h1>
            <p className="max-w-2xl text-base text-[#9999AA] sm:text-lg">
              Clean supported Google Flow Omni watermarks from your images and videos, directly in your browser.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <Button size="lg" onClick={() => onNavigate('video')}>
              <FileVideo className="h-4 w-4" />
              Open Video Cleaner
              <ArrowRight className="h-4 w-4" />
            </Button>
            <Button variant="secondary" size="lg" onClick={() => onNavigate('image')}>
              <FileImage className="h-4 w-4 text-[#8B5CF6]" />
              Open Image Cleaner
            </Button>
            <Button variant="outline" size="lg" onClick={() => onNavigate('batch')}>
              <Layers className="h-4 w-4 text-[#6D7CFF]" />
              Batch Queue
            </Button>
          </div>

          <div className="flex flex-wrap gap-x-6 gap-y-2 pt-2 text-xs text-[#9999AA]">
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              No credits or subscriptions
            </span>
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              No server uploads
            </span>
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              Direct audio stream copy
            </span>
            <span className="flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
              SynthID untouched
            </span>
          </div>
        </div>
      </section>

      {/* Primary Workspace Cards */}
      <section className="grid gap-5 md:grid-cols-2">
        <Card
          onClick={() => onNavigate('video')}
          className="group cursor-pointer border-[#292938] transition-all duration-200 hover:border-[#6D7CFF]/60 hover:bg-[#161622]"
        >
          <CardHeader>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#6D7CFF]/35 bg-[#6D7CFF]/15 text-[#6D7CFF]">
                <FileVideo className="h-5 w-5" />
              </div>
              <Badge variant="blue">Priority Studio · WebCodecs</Badge>
            </div>
            <CardTitle className="text-lg group-hover:text-[#C3CAFF] transition-colors">
              Video Cleaner
            </CardTitle>
            <CardDescription>
              Frame-by-frame Google Flow Omni &amp; Veo video watermark reconstruction via browser WebCodecs and Mediabunny.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs text-[#9999AA]">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
                <span className="block text-[10px] uppercase tracking-wider">Containers</span>
                <span className="font-mono text-[#F8F8FC]">MP4 · MOV · WebM</span>
              </div>
              <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
                <span className="block text-[10px] uppercase tracking-wider">Audio Pipeline</span>
                <span className="font-mono text-emerald-300">Direct Stream Copy</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 font-medium text-[#6D7CFF]">
              <span>Launch Video Studio</span>
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
            </div>
          </CardContent>
        </Card>

        <Card
          onClick={() => onNavigate('image')}
          className="group cursor-pointer border-[#292938] transition-all duration-200 hover:border-[#8B5CF6]/60 hover:bg-[#161622]"
        >
          <CardHeader>
            <div className="mb-2 flex items-center justify-between">
              <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-[#8B5CF6]/35 bg-[#8B5CF6]/15 text-[#8B5CF6]">
                <FileImage className="h-5 w-5" />
              </div>
              <Badge variant="default">Lossless PNG + ICC</Badge>
            </div>
            <CardTitle className="text-lg group-hover:text-[#D8C7FF] transition-colors">
              Image Cleaner
            </CardTitle>
            <CardDescription>
              Exact reverse-alpha recovery for Omni &amp; Omni Flash images with 100% bit-exact pixel preservation outside the watermark region.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-xs text-[#9999AA]">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
                <span className="block text-[10px] uppercase tracking-wider">Formats</span>
                <span className="font-mono text-[#F8F8FC]">PNG · JPG · WebP</span>
              </div>
              <div className="rounded-lg border border-[#292938] bg-[#0d0d14] px-3 py-2">
                <span className="block text-[10px] uppercase tracking-wider">Inspection</span>
                <span className="font-mono text-[#D8C7FF]">Slider &amp; 400% Zoom</span>
              </div>
            </div>
            <div className="flex items-center gap-1.5 font-medium text-[#8B5CF6]">
              <span>Launch Image Studio</span>
              <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover:translate-x-1" />
            </div>
          </CardContent>
        </Card>
      </section>

      {/* Universal Smart Dropzone */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[#9999AA]">
            Quick Upload Workspace
          </h2>
          <span className="text-xs text-[#9999AA]">
            Auto-routes single image, video, or mixed batch
          </span>
        </div>

        <Dropzone
          accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm,.png,.jpg,.jpeg,.webp,.mp4,.mov,.webm"
          multiple
          title="Drop images or videos anywhere here to start"
          subtitle="Single video opens Video Cleaner, single or multiple images open Image Cleaner, and mixed media opens Batch Cleanup."
          formatsLabel="PNG · JPG · JPEG · WEBP · MP4 · MOV · WEBM"
          onFilesSelected={(files) => {
            const validImgCount = files.filter((f) => validateImageFile(f).valid).length;
            const validVidCount = files.filter((f) => validateVideoFile(f).valid).length;
            if (validImgCount > 0 || validVidCount > 0) {
              onRouteFiles(files);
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
                Upload a Google Flow Omni image or video above, or open Video Cleaner / Image Cleaner to inspect watermark reconstruction quality live.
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

      {/* Media Enhancement Studio Quick Access */}
      <section aria-label="Media Enhancement Suite" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-wider text-[#9999AA]">
            Media Enhancement Suite
          </h2>
          <span className="text-xs text-[#9999AA]">
            AI Super-Resolution &amp; Adaptive Compression · 100% Client-Side
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {[
            {
              id: 'image-upscaler' as AppRouteId,
              title: 'Image Upscaler',
              desc: '1× / 2× SPAN & 4× Real-ESRGAN tiled WebGPU enhancement.',
              icon: Sparkles,
              accent: 'text-[#8B5CF6]',
            },
            {
              id: 'video-upscaler' as AppRouteId,
              title: 'Video Upscaler',
              desc: 'Temporal anti-flicker frame enhancement with audio intact.',
              icon: FileVideo,
              accent: 'text-[#6D7CFF]',
            },
            {
              id: 'image-compressor' as AppRouteId,
              title: 'Image Compressor',
              desc: 'WebP, AVIF, JPEG & PNG adaptive KB/MB target compression.',
              icon: Minimize2,
              accent: 'text-emerald-400',
            },
            {
              id: 'video-compressor' as AppRouteId,
              title: 'Video Compressor',
              desc: 'H.264, H.265, AV1 & VP9 constant-quality or target size.',
              icon: FileVideo,
              accent: 'text-[#C3CAFF]',
            },
            {
              id: 'upscale-compress' as AppRouteId,
              title: 'Upscale + Compress',
              desc: 'Chain neural upscaling directly into format comparison.',
              icon: Wand2,
              accent: 'text-[#D8C7FF]',
            },
          ].map((tool) => {
            const Icon = tool.icon;
            return (
              <button
                key={tool.id}
                type="button"
                onClick={() => onNavigate(tool.id)}
                className="group rounded-2xl border border-[#292938] bg-[#12121A]/85 p-3.5 text-left transition-all hover:border-[#8B5CF6]/55 hover:bg-[#191924] cursor-pointer"
              >
                <div className="flex items-center justify-between">
                  <Icon className={`h-4 w-4 ${tool.accent}`} />
                  <ArrowRight className="h-3.5 w-3.5 text-[#9999AA] transition-transform group-hover:translate-x-0.5" />
                </div>
                <span className="mt-2 block text-sm font-semibold text-[#F8F8FC]">
                  {tool.title}
                </span>
                <span className="mt-1 block text-[11px] leading-relaxed text-[#9999AA]">
                  {tool.desc}
                </span>
              </button>
            );
          })}
        </div>
      </section>

      {/* Public Documentation & Cleanup Guides (crawlable internal links & HTML overview) */}
      <section aria-label="Guides and Studio Documentation" className="space-y-3 border-t border-[#292938] pt-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-[#9999AA]">
              Guides &amp; Architecture Documentation
            </h2>
            <p className="text-xs text-[#9999AA]">
              Learn how LumaMend reconstructs Google Flow Omni images &amp; videos at original resolution in your browser.
            </p>
          </div>
          <div className="flex items-center gap-2 text-xs">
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
