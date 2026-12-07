export type StudioRouteId =
  | 'home'
  | 'image'
  | 'video'
  | 'batch'
  | 'settings'
  | 'image-upscaler'
  | 'video-upscaler'
  | 'image-compressor'
  | 'video-compressor'
  | 'upscale-compress';

export type PublicDocRouteId =
  | 'features'
  | 'how-it-works'
  | 'image-cleanup-guide'
  | 'video-cleanup-guide'
  | 'privacy-policy'
  | 'faq'
  | 'contact';

export type AppRouteId = StudioRouteId | PublicDocRouteId;

export interface RouteSeoMeta {
  id: AppRouteId;
  path: string;
  navLabel: string;
  title: string;
  description: string;
  keywords: string;
  changefreq: 'weekly' | 'monthly';
  priority: string;
}

const DEFAULT_FALLBACK_SITE_URL = 'https://lumamend.vercel.app';

export function resolveSiteOrigin(): string {
  const configured =
    typeof import.meta !== 'undefined' && import.meta.env?.VITE_SITE_URL
      ? String(import.meta.env.VITE_SITE_URL).trim()
      : '';
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  if (
    typeof window !== 'undefined' &&
    window.location?.origin &&
    !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(window.location.origin)
  ) {
    return window.location.origin.replace(/\/+$/, '');
  }
  return DEFAULT_FALLBACK_SITE_URL;
}

export const ROUTE_LIST: RouteSeoMeta[] = [
  {
    id: 'home',
    path: '/',
    navLabel: 'Home',
    title: 'LumaMend – AI Image & Video Cleanup Studio',
    description:
      'Clean supported visible watermarks from your own AI-generated images and videos with LumaMend. Process media locally and export at original dimensions.',
    keywords:
      'Google Flow image cleanup, Google Flow video cleanup, AI image cleanup tool, AI video cleanup tool, online media cleanup, image reconstruction tool, LumaMend',
    changefreq: 'weekly',
    priority: '1.0',
  },
  {
    id: 'video',
    path: '/video-cleaner',
    navLabel: 'Video Cleaner',
    title: 'Video Cleanup Studio – LumaMend | Google Flow Video Cleanup',
    description:
      'Frame-by-frame browser WebCodecs video cleanup for your own Google Flow Omni & Veo clips. Preserve original resolution, FPS, timestamps, and audio stream copy.',
    keywords:
      'Google Flow video cleanup, AI video cleanup tool, WebCodecs MP4 cleanup, lossless video export, LumaMend',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'image',
    path: '/image-cleaner',
    navLabel: 'Image Cleaner',
    title: 'Image Cleanup Studio – LumaMend | Google Flow Image Cleanup',
    description:
      'Remove supported visible watermarks from PNG, JPG, and WebP images locally in your browser with reverse-alpha math, LaMa reconstruction, and lossless PNG export.',
    keywords:
      'Google Flow image cleanup, AI image cleanup tool, image reconstruction tool, lossless PNG export, LumaMend',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'batch',
    path: '/batch-cleanup',
    navLabel: 'Batch Cleanup',
    title: 'Batch Media Cleanup Queue – LumaMend',
    description:
      'Clean multiple authorized AI-generated images and videos locally in a sequential WebCodecs queue and export validated ZIP archives without losing native dimensions.',
    keywords: 'batch media cleanup, online media cleanup, ZIP export, LumaMend',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'settings',
    path: '/settings',
    navLabel: 'Settings',
    title: 'Studio Settings & Browser Diagnostics – LumaMend',
    description:
      'Configure LumaMend image and video export profiles, reconstruction defaults, IndexedDB preferences, and verify browser WebCodecs and WebGPU capabilities.',
    keywords: 'WebCodecs browser compatibility, LumaMend settings, lossless export settings',
    changefreq: 'monthly',
    priority: '0.6',
  },
  {
    id: 'image-upscaler',
    path: '/image-upscaler',
    navLabel: 'Image Upscaler',
    title: 'AI Image Upscaler (2× & 4× WebGPU) – LumaMend Studio',
    description:
      'Upscale PNG, JPG, and WebP images locally by 1×, 2×, or 4× in your browser using tiled SPAN and Real-ESRGAN ONNX models on WebGPU with alpha preservation.',
    keywords: 'AI image upscaler, Real-ESRGAN WebGPU, SPAN 2x ONNX, online image upscaler, LumaMend',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'video-upscaler',
    path: '/video-upscaler',
    navLabel: 'Video Upscaler',
    title: 'AI Video Upscaler with Temporal Stability – LumaMend Studio',
    description:
      'Enhance and upscale MP4 and WebM videos in your browser with frame-by-frame ONNX super-resolution, anti-flicker temporal stabilization, and audio preservation.',
    keywords: 'AI video upscaler, browser video upscaler, WebCodecs super resolution, LumaMend',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'image-compressor',
    path: '/image-compressor',
    navLabel: 'Image Compressor',
    title: 'Smart Image Compressor (WebP, AVIF, JPEG, PNG) – LumaMend',
    description:
      'Compress images to WebP, AVIF, JPEG, or PNG with adaptive KB/MB target size search, PSNR quality guardrails, alpha transparency preservation, and ZIP export.',
    keywords: 'smart image compressor, target file size AVIF WebP, browser image optimizer, LumaMend',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'video-compressor',
    path: '/video-compressor',
    navLabel: 'Video Compressor',
    title: 'Smart Video Compressor (H.264, H.265, AV1, VP9) – LumaMend',
    description:
      'Compress MP4, MOV, and WebM videos locally using WebCodecs hardware encoding for H.264, H.265, AV1, and VP9 with target bitrate control and original audio.',
    keywords: 'smart video compressor, WebCodecs H265 AV1 compressor, MP4 size reducer, LumaMend',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'upscale-compress',
    path: '/upscale-compress',
    navLabel: 'Upscale + Compress',
    title: 'Upscale + Compress Combined Workflow – LumaMend Studio',
    description:
      'Run AI super-resolution followed immediately by WebP/AVIF format comparison or H.265/AV1 video compression cleanly in your browser.',
    keywords: 'upscale and compress, AI upscale WebP AVIF workflow, LumaMend',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'features',
    path: '/features',
    navLabel: 'Features',
    title: 'Features – LumaMend AI Image & Video Cleanup Studio',
    description:
      'Explore LumaMend features: hybrid reverse-alpha and LaMa neural inpainting, frame-by-frame WebCodecs video reconstruction, export validation, and 100% browser privacy.',
    keywords:
      'LumaMend features, AI image cleanup tool, AI video cleanup tool, reverse alpha reconstruction, WebCodecs',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'how-it-works',
    path: '/how-it-works',
    navLabel: 'How It Works',
    title: 'How It Works – Local Media Reconstruction | LumaMend',
    description:
      'Learn how LumaMend detects supported Google Flow Omni and Veo overlays, unblends semi-transparent alpha regions, runs structure-aware LaMa inpainting, and validates exports.',
    keywords:
      'image reconstruction tool, how LumaMend works, reverse-alpha math, optical flow video cleanup',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'image-cleanup-guide',
    path: '/image-cleanup-guide',
    navLabel: 'Image Cleanup Guide',
    title: 'Google Flow Image Cleanup Guide – Lossless PNG & Reconstruction | LumaMend',
    description:
      'Step-by-step guide to cleaning supported visible marks from PNG, JPG, and WebP images locally in LumaMend while preserving native dimensions and ICC profiles.',
    keywords:
      'Google Flow image cleanup guide, AI image cleanup tool, preserve original resolution, lossless PNG',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'video-cleanup-guide',
    path: '/video-cleanup-guide',
    navLabel: 'Video Cleanup Guide',
    title: 'Google Flow Video Cleanup Guide – WebCodecs MP4 Studio | LumaMend',
    description:
      'Step-by-step guide to frame-by-frame video cleanup for MP4, MOV, and WebM clips using browser WebCodecs, direct audio copy, and metadata verification.',
    keywords:
      'Google Flow video cleanup guide, AI video cleanup tool, MP4 frame cleanup, preserve FPS and audio',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'privacy-policy',
    path: '/privacy-policy',
    navLabel: 'Privacy Policy',
    title: 'Privacy Policy – Client-Side Media Processing | LumaMend',
    description:
      'Transparent privacy policy for LumaMend. All decoding, watermark reconstruction, and media encoding happen locally inside your browser without uploading user files.',
    keywords: 'LumaMend privacy policy, client-side media cleanup, zero uploads',
    changefreq: 'monthly',
    priority: '0.7',
  },
  {
    id: 'faq',
    path: '/faq',
    navLabel: 'FAQ',
    title: 'Frequently Asked Questions – LumaMend Cleanup Studio',
    description:
      'Answers to common questions about LumaMend supported formats, lossless vs visually lossless export, original resolution preservation, audio sync, and browser requirements.',
    keywords: 'LumaMend FAQ, WebCodecs support, lossless PNG export, Google Flow cleanup FAQ',
    changefreq: 'monthly',
    priority: '0.7',
  },
  {
    id: 'contact',
    path: '/contact',
    navLabel: 'Contact',
    title: 'Contact & Creator Information – Muhammed Ashad K | LumaMend',
    description:
      'Contact Muhammed Ashad K, creator of LumaMend. Connect via email, website, LinkedIn, Behance, Instagram, Pinterest, or WhatsApp for support and feedback.',
    keywords: 'contact LumaMend, Muhammed Ashad K, LumaMend creator',
    changefreq: 'monthly',
    priority: '0.6',
  },
];

export const ROUTE_MAP: Record<AppRouteId, RouteSeoMeta> = ROUTE_LIST.reduce(
  (acc, item) => {
    acc[item.id] = item;
    return acc;
  },
  {} as Record<AppRouteId, RouteSeoMeta>
);

export const PUBLIC_DOC_ROUTE_IDS: PublicDocRouteId[] = [
  'features',
  'how-it-works',
  'image-cleanup-guide',
  'video-cleanup-guide',
  'privacy-policy',
  'faq',
  'contact',
];

export function normalizePathname(pathname: string): string {
  const clean = pathname.split('?')[0].split('#')[0].trim();
  if (!clean || clean === '/') return '/';
  return clean.replace(/\/+$/, '');
}

export function pathToRouteId(pathname: string): AppRouteId {
  const norm = normalizePathname(pathname);
  const found = ROUTE_LIST.find((r) => r.path === norm);
  return found ? found.id : 'home';
}

export function isPublicDocRoute(id: AppRouteId): id is PublicDocRouteId {
  return (PUBLIC_DOC_ROUTE_IDS as string[]).includes(id);
}
