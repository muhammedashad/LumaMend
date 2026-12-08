import {
  ArrowRight,
  CheckCircle2,
  Cpu,
  FileImage,
  FileVideo,
  Globe,
  HelpCircle,
  Lock,
  Mail,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { ROUTE_MAP, type AppRouteId, type PublicDocRouteId } from '@/seo/routes';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface PublicContentViewProps {
  routeId: PublicDocRouteId;
  onNavigate: (route: AppRouteId) => void;
}

const CONTACT_CHANNELS = [
  {
    label: 'Website',
    value: 'www.muhammedashad.com',
    href: 'https://www.muhammedashad.com/',
  },
  {
    label: 'Email',
    value: 'muhammedashad2005@gmail.com',
    href: 'mailto:muhammedashad2005@gmail.com',
  },
  {
    label: 'LinkedIn',
    value: 'linkedin.com/in/muhammed-ashad-79a329388',
    href: 'https://www.linkedin.com/in/muhammed-ashad-79a329388/',
  },
  {
    label: 'Behance',
    value: 'behance.net/muhammedashad',
    href: 'https://www.behance.net/muhammedashad',
  },
  {
    label: 'Instagram',
    value: '@as.hxd',
    href: 'https://www.instagram.com/as.hxd/',
  },
  {
    label: 'Pinterest',
    value: 'muhammedashad2005',
    href: 'https://in.pinterest.com/muhammedashad2005/',
  },
  {
    label: 'WhatsApp',
    value: '+91 85909 56012',
    href: 'https://wa.me/918590956012',
  },
];

export function PublicContentView({ routeId, onNavigate }: PublicContentViewProps) {
  const handleLink = (e: React.MouseEvent<HTMLAnchorElement>, target: AppRouteId) => {
    e.preventDefault();
    onNavigate(target);
  };

  return (
    <article className="space-y-8">
      <nav aria-label="Guide navigation" className="flex flex-wrap items-center gap-2 text-xs">
        <a
          href="/"
          onClick={(e) => handleLink(e, 'home')}
          className="rounded-lg border border-[#292938] bg-[#12121A] px-2.5 py-1.5 text-[#9999AA] hover:border-[#8B5CF6]/50 hover:text-[#F8F8FC]"
        >
          ← Studio Home
        </a>
        {(
          [
            'features',
            'how-it-works',
            'image-cleanup-guide',
            'video-cleanup-guide',
            'privacy-policy',
            'faq',
            'contact',
          ] as PublicDocRouteId[]
        ).map((id) => {
          const r = ROUTE_MAP[id];
          const active = id === routeId;
          return (
            <a
              key={id}
              href={r.path}
              onClick={(e) => handleLink(e, id)}
              className={`rounded-lg border px-2.5 py-1.5 transition-colors ${
                active
                  ? 'border-[#8B5CF6]/60 bg-[#191924] text-[#F8F8FC] font-medium'
                  : 'border-[#292938] bg-[#12121A] text-[#9999AA] hover:text-[#F8F8FC]'
              }`}
            >
              {r.navLabel}
            </a>
          );
        })}
      </nav>

      {routeId === 'features' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="default">
              <Sparkles className="h-3 w-3" />
              Studio Capabilities
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              LumaMend Features — Built for Original Media Preservation
            </h1>
            <p className="max-w-3xl text-base text-[#9999AA]">
              Clean supported visible Google Flow Omni, Omni Flash, Veo, and Gemini sparkle overlays from your own images and videos inside your browser, with zero server uploads, low-confidence guardrails, and strict resolution checks.
            </p>
          </header>

          <div className="grid gap-5 md:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <FileImage className="h-5 w-5 text-[#8B5CF6]" />
                  Lossless Image Reconstruction
                </CardTitle>
                <CardDescription>
                  PNG, JPG, JPEG, and WebP processed at native pixel dimensions.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-[#9999AA]">
                <p>
                  Recovers semi-transparent overlay regions using calibrated reverse-alpha math and automatically escalates outline halos or opaque regions to local structure-aware LaMa WebGPU/WASM inpainting.
                </p>
                <p>
                  Unaffected pixels outside the calibrated mask stay bit-for-bit untouched in Lossless PNG mode, with ICC color profile preservation.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <FileVideo className="h-5 w-5 text-[#6D7CFF]" />
                  Frame-by-Frame WebCodecs Video Engine
                </CardTitle>
                <CardDescription>
                  MP4, MOV, and WebM decoding and muxing directly in a Web Worker.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-[#9999AA]">
                <p>
                  Processes every frame at source resolution and source FPS, preserving original packet timing and copying compatible AAC/Opus/MP3 audio streams without re-encoding.
                </p>
                <p>
                  Includes an interactive all-frames scrub &amp; split-view playback player and validates output dimensions, frame count, monotonic timestamps, and audio sync before enabling download.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <ShieldCheck className="h-5 w-5 text-emerald-400" />
                  Pre-Download Metadata Verification
                </CardTitle>
                <CardDescription>
                  Honest lossless reporting with zero silent downscaling.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-[#9999AA]">
                <p>
                  Every export runs through the export validation module before unlocking download. Lossy encodes are never falsely labeled lossless.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Lock className="h-5 w-5 text-emerald-400" />
                  100% Local Privacy &amp; Free Access
                </CardTitle>
                <CardDescription>
                  No credit systems, no login walls, and no remote file transfers.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2 text-sm text-[#9999AA]">
                <p>
                  All inference weights, WASM binaries, and encoding steps run inside browser memory on your own hardware.
                </p>
              </CardContent>
            </Card>
          </div>
        </section>
      )}

      {routeId === 'how-it-works' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="blue">
              <Cpu className="h-3 w-3" />
              Processing Pipeline
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              How LumaMend Reconstructs Clean Images &amp; Videos
            </h1>
            <p className="max-w-3xl text-base text-[#9999AA]">
              A deterministic multi-stage hybrid pipeline that prioritizes exact background recovery over destructive blurring or unguided regeneration.
            </p>
          </header>

          <div className="grid gap-4 md:grid-cols-3">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">1. Aspect-Aware Detection</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA] space-y-2">
                <p>
                  LumaMend scans corner candidates across proportional scales to locate supported Flow Omni speckles, compact Omni Flash stamps, and Veo wordmarks without hardcoding fixed coordinates.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">2. Hybrid Reconstruction</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA] space-y-2">
                <p>
                  Translucent regions use calibrated reverse-alpha math. Semi-opaque borders, H.264 ringing halos, or opaque patches use a 3-layer mask + local ONNX LaMa neural inpainting and surface color harmonization.
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">3. Verified Original Export</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA] space-y-2">
                <p>
                  Before enabling download, LumaMend inspects output dimensions, MIME type, bit-exact exterior pixels (PNG), MP4 container integrity, timestamps, and audio alignment.
                </p>
              </CardContent>
            </Card>
          </div>
        </section>
      )}

      {routeId === 'image-cleanup-guide' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="default">Image Cleanup Guide</Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              Google Flow Image Cleanup Guide
            </h1>
            <p className="max-w-3xl text-base text-[#9999AA]">
              How to clean supported visible watermarks from your authorized AI-generated PNG, JPG, and WebP images without cropping, resizing, or losing color profiles.
            </p>
          </header>

          <Card>
            <CardContent className="p-6 space-y-4 text-sm text-[#9999AA]">
              <h2 className="text-lg font-semibold text-[#F8F8FC]">Step-by-Step Workflow</h2>
              <ol className="list-decimal pl-5 space-y-2">
                <li>
                  Open the{' '}
                  <a
                    href="/image-cleaner"
                    onClick={(e) => handleLink(e, 'image')}
                    className="text-[#D8C7FF] underline underline-offset-4"
                  >
                    Image Cleaner Studio
                  </a>{' '}
                  and drop one or multiple PNG, JPG, JPEG, or WebP images.
                </li>
                <li>
                  Inspect the auto-detected region in the <strong>Before / After Slider</strong> or at 100%–400% native pixel zoom. Use Manual Alignment, Reverse-Alpha Gain, or the Manual Mask Brush if an image uses custom framing.
                </li>
                <li>
                  Select <strong>PNG Lossless</strong> (recommended to keep every outside pixel bit-exact and preserve ICC profiles) or <strong>Original Format</strong> when you want matching file extensions.
                </li>
                <li>
                  Click <strong>Process &amp; Export Clean Image</strong>. After export validation verifies matching dimensions and preserved background pixels, download the image individually or as a Batch ZIP archive.
                </li>
              </ol>
            </CardContent>
          </Card>
        </section>
      )}

      {routeId === 'video-cleanup-guide' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="blue">Video Cleanup Guide</Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              Google Flow &amp; Veo Video Cleanup Guide
            </h1>
            <p className="max-w-3xl text-base text-[#9999AA]">
              Decode, reconstruct, preview across all frames, and export clean MP4, MOV, or WebM clips with native FPS and synchronized audio directly in desktop Chrome or Edge.
            </p>
          </header>

          <Card>
            <CardContent className="p-6 space-y-4 text-sm text-[#9999AA]">
              <h2 className="text-lg font-semibold text-[#F8F8FC]">Step-by-Step Video Workflow</h2>
              <ol className="list-decimal pl-5 space-y-2">
                <li>
                  Open the{' '}
                  <a
                    href="/video-cleaner"
                    onClick={(e) => handleLink(e, 'video')}
                    className="text-[#C3CAFF] underline underline-offset-4"
                  >
                    Video Cleaner Studio
                  </a>{' '}
                  and load an MP4, MOV, or WebM video file.
                </li>
                <li>
                  Click <strong>Play All Frames</strong> or step frame-by-frame with <strong>-1 / +1 Frame</strong> and the timeline scrubber to verify cleanup calibration before full encoding.
                </li>
                <li>
                  Choose <strong>Lossless (If Supported)</strong> or <strong>High-Quality Master</strong> under Pre-Export Pipeline Plan. Enable Dynamic Corner Tracking if your clip switches corners across scene cuts.
                </li>
                <li>
                  Run <strong>Start Frame-by-Frame Cleanup</strong>. LumaMend flushes WebCodecs encoders, finalizes the container, verifies timestamps and audio sync, and unlocks download once playback checks pass.
                </li>
              </ol>
            </CardContent>
          </Card>
        </section>
      )}

      {routeId === 'privacy-policy' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="success">
              <Lock className="h-3 w-3" />
              Zero Upload Architecture
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              LumaMend Privacy Policy
            </h1>
            <p className="max-w-3xl text-base text-[#9999AA]">
              Transparent disclosure of how files, model downloads, and browser storage behave in LumaMend.
            </p>
          </header>

          <Card>
            <CardContent className="p-6 space-y-4 text-sm text-[#9999AA]">
              <h2 className="text-lg font-semibold text-[#F8F8FC]">1. User Media Stays on Your Device</h2>
              <p>
                LumaMend does not upload your uploaded images or videos to any server or third-party API. Decoding, mask detection, reverse-alpha math, neural inference, and MP4/PNG encoding execute strictly inside local browser memory (Web Workers, Canvas, WebCodecs, and WebGPU/WASM).
              </p>
              <h2 className="text-lg font-semibold text-[#F8F8FC]">2. Static Assets &amp; Local Preferences</h2>
              <p>
                When you trigger neural LaMa reconstruction or preload AI weights, your browser downloads static ONNX Runtime WebAssembly files (`/ort/`) and model weights (`/models/`) directly from the static site host and may cache them locally in browser CacheStorage. Optional studio settings are stored locally via IndexedDB only when enabled.
              </p>
              <h2 className="text-lg font-semibold text-[#F8F8FC]">3. Authorized Media Responsibility</h2>
              <p>
                LumaMend is built for creators cleaning visible corner marks on media they generated or are authorized to edit. Invisible forensic provenance watermarks such as SynthID are intentionally left untouched.
              </p>
            </CardContent>
          </Card>
        </section>
      )}

      {routeId === 'faq' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="secondary">
              <HelpCircle className="h-3 w-3 text-[#8B5CF6]" />
              Frequently Asked Questions
            </Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              LumaMend FAQ
            </h1>
          </header>

          <div className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Does LumaMend resize or crop exported files?</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA]">
                No. Every image and video is decoded at native source resolution and checked by the export validation module before download unlocks. Dimension or aspect ratio mismatches fail validation rather than silently outputting cropped media.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">When is video export bit-exact lossless vs high-quality re-encode?</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA]">
                Because editing frames in the watermark region requires re-encoding video frames, true mathematical lossless compression depends on browser WebCodecs codec support (for example VP9/AV1 Q=0). Standard H.264/MP4 encodes use high-bitrate visually lossless settings and are always labeled accurately as High-Quality Visually Lossless Re-encode rather than falsely claiming lossless output.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Which browsers support full Video Cleanup?</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA]">
                Modern desktop Chromium browsers (Google Chrome, Microsoft Edge, Brave) with WebCodecs `VideoDecoder`, `VideoEncoder`, and `OffscreenCanvas` provide full video cleanup and hardware-accelerated WebGPU LaMa support.
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Are any accounts, credits, or subscriptions required?</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-[#9999AA]">
                No. LumaMend runs client-side with zero credit limits, paywalls, or sign-in requirements.
              </CardContent>
            </Card>
          </div>
        </section>
      )}

      {routeId === 'contact' && (
        <section className="space-y-6">
          <header className="space-y-3">
            <Badge variant="default">Creator &amp; Support</Badge>
            <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
              Contact LUMAMEND
            </h1>
            <p className="max-w-3xl text-base text-[#9999AA]">
              LUMAMEND is independently designed and developed by Muhammed Ashad K. Reach out directly for feedback, bug reports, or collaboration inquiries.
            </p>
          </header>

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {CONTACT_CHANNELS.map((ch) => (
              <Card key={ch.label} className="border-[#292938] bg-[#12121A]">
                <CardContent className="p-4 space-y-1.5">
                  <span className="text-[11px] uppercase tracking-wider text-[#9999AA]">
                    {ch.label}
                  </span>
                  <a
                    href={ch.href}
                    target={ch.href.startsWith('mailto:') ? undefined : '_blank'}
                    rel={ch.href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                    className="flex min-h-[44px] sm:min-h-0 items-center justify-between gap-2 text-sm font-medium text-[#D8C7FF] hover:text-[#F8F8FC] min-w-0"
                  >
                    <span className="truncate">{ch.value}</span>
                    {ch.label === 'Email' ? (
                      <Mail className="h-4 w-4 shrink-0" />
                    ) : (
                      <Globe className="h-4 w-4 shrink-0" />
                    )}
                  </a>
                </CardContent>
              </Card>
            ))}
          </div>
        </section>
      )}

      <Card className="border-[#8B5CF6]/30 bg-[#12121A]">
        <CardContent className="flex flex-wrap items-center justify-between gap-4 p-5">
          <div className="space-y-1">
            <h2 className="flex items-center gap-2 text-base font-semibold text-[#F8F8FC]">
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
              Ready to Clean Your Media Locally?
            </h2>
            <p className="text-xs text-[#9999AA]">
              Launch the browser studio with original dimension preservation and pre-download validation.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5 w-full sm:w-auto">
            <Button size="lg" className="w-full sm:w-auto min-h-[44px]" onClick={() => onNavigate('image')}>
              <FileImage className="h-4 w-4" />
              Open Image Cleaner
            </Button>
            <Button size="lg" className="w-full sm:w-auto min-h-[44px]" variant="secondary" onClick={() => onNavigate('video')}>
              <FileVideo className="h-4 w-4 text-[#6D7CFF]" />
              Open Video Cleaner
              <ArrowRight className="h-4 w-4" />
            </Button>
          </div>
        </CardContent>
      </Card>
    </article>
  );
}
