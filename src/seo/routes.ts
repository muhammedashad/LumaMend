export type StudioRouteId =
  | 'home'
  | 'image'
  | 'video'
  | 'batch'
  | 'batch-processor'
  | 'settings'
  | 'image-upscaler'
  | 'video-upscaler'
  | 'image-compressor'
  | 'video-compressor'
  | 'upscale-compress'
  | 'format-converter'
  | 'image-converter'
  | 'image-resizer'
  | 'video-converter'
  | 'video-cutter'
  | 'video-merger'
  | 'video-to-gif'
  | 'video-to-mp3'
  | 'metadata-viewer'
  | 'background-remover'
  | 'ai-image-enhancer'
  | 'object-cleanup'
  | 'ocr'
  | 'ai-lab'
  | 'audio-converter'
  | 'audio-compressor'
  | 'speech-to-text'
  | 'pdf-tools'
  | 'gemini-watermark-cleanup'
  | 'google-flow-cleanup';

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

const DEFAULT_FALLBACK_SITE_URL = 'https://lumamend.netlify.app';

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
    title: 'LumaMend Studio – Free Online Image & Video Tools',
    description:
      'Convert, compress, resize and enhance your media with free browser-based image, video and audio tools.',
    keywords:
      'Free online media tools, Image converter online, Video converter online, Image compressor, Video compressor, AI image upscaler, Video upscaler, GIF maker, Video to MP3, WebP converter, MP4 converter, LumaMend Studio',
    changefreq: 'weekly',
    priority: '1.0',
  },
  {
    id: 'format-converter',
    path: '/format-converter',
    navLabel: 'Format Converter',
    title: 'Universal Format Converter (Image, Video & Audio) – LumaMend Studio',
    description:
      'Convert PNG, JPG, WebP, AVIF, GIF, TIFF, SVG, MP4, MOV, WebM, MKV, MP3, WAV, M4A, and OGG locally in your browser with codec detection and ZIP download.',
    keywords:
      'format converter, online media converter, image converter online, video converter online, audio converter, WebP converter, MP4 converter',
    changefreq: 'weekly',
    priority: '0.95',
  },
  {
    id: 'image-converter',
    path: '/image-converter',
    navLabel: 'Image Converter',
    title: 'Image Converter Online (PNG, JPG, WebP, AVIF, GIF, TIFF, SVG) – LumaMend Studio',
    description:
      'Convert images locally between PNG, JPEG, WebP, AVIF, GIF, and APNG, inspect EXIF metadata, sample pixel colors, and export batch ZIPs at native resolution.',
    keywords: 'Image converter online, WebP converter, AVIF converter, TIFF to PNG, SVG to PNG, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'image-resizer',
    path: '/image-resizer',
    navLabel: 'Image Resizer',
    title: 'Image Resizer, Cropper, Rotator & Enhancer – LumaMend Studio',
    description:
      'Resize images with Lanczos-3 resampling, crop by aspect presets, rotate/flip cleanly, denoise, sharpen, and compare before and after locally in your browser.',
    keywords: 'image resizer, image cropper, image rotator, image sharpener, online image editor, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'image',
    path: '/image-cleaner',
    navLabel: 'Image Cleaner',
    title: 'Image Cleanup Studio – LumaMend Studio | Google Flow Image Cleanup',
    description:
      'Remove supported visible watermarks from PNG, JPG, and WebP images locally in your browser with reverse-alpha math, LaMa reconstruction, and lossless PNG export.',
    keywords:
      'Google Flow image cleanup, AI image cleanup tool, image reconstruction tool, lossless PNG export, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'gemini-watermark-cleanup',
    path: '/gemini-watermark-cleanup',
    navLabel: 'Gemini Watermark Cleanup',
    title: 'Gemini Visible Sparkle Cleanup – LumaMend Studio | Texture-Safe Reconstruction',
    description:
      'Remove visible corner sparkle overlays on authorized Google Gemini AI images in your browser with multiscale edge detection, safe confidence gating, and lossless PNG export.',
    keywords:
      'Gemini watermark cleanup, Gemini sparkle remover, Google Gemini corner icon cleanup, browser reverse alpha reconstruction, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'google-flow-cleanup',
    path: '/google-flow-cleanup',
    navLabel: 'Google Flow Cleanup',
    title: 'Google Flow Omni & Veo Cleanup – LumaMend Studio | Lossless Local Studio',
    description:
      'Dedicated browser-based cleanup for Google Flow Omni, Omni Flash, and Veo watermarks with reverse-alpha reconstruction, pixel-exact preservation, and C2PA provenance notice.',
    keywords:
      'Google Flow cleanup, Flow Omni watermark remover, Veo video watermark cleanup, reverse alpha browser studio, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'image-upscaler',
    path: '/image-upscaler',
    navLabel: 'Image Upscaler',
    title: 'AI Image Upscaler (2× & 4× WebGPU) – LumaMend Studio',
    description:
      'Upscale PNG, JPG, and WebP images locally by 1×, 2×, or 4× in your browser using tiled SPAN and Real-ESRGAN ONNX models on WebGPU with alpha preservation.',
    keywords: 'AI image upscaler, Real-ESRGAN WebGPU, SPAN 2x ONNX, online image upscaler, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'image-compressor',
    path: '/image-compressor',
    navLabel: 'Image Compressor',
    title: 'Smart Image Compressor (WebP, AVIF, JPEG, PNG) – LumaMend Studio',
    description:
      'Compress images to WebP, AVIF, JPEG, or PNG with adaptive KB/MB target size search, PSNR quality guardrails, alpha transparency preservation, and ZIP export.',
    keywords: 'Image compressor, smart image compressor, target file size AVIF WebP, browser image optimizer, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'video-converter',
    path: '/video-converter',
    navLabel: 'Video Converter',
    title: 'Video Converter Online (MP4, MOV, WebM, MKV, GIF) – LumaMend Studio',
    description:
      'Convert MP4, MOV, WebM, and MKV videos locally using WebCodecs hardware acceleration and direct stream copying with original resolution and audio options.',
    keywords: 'Video converter online, MP4 converter, WebM converter, MKV converter, WebCodecs video converter, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'video',
    path: '/video-cleaner',
    navLabel: 'Video Cleaner',
    title: 'Video Cleanup Studio – LumaMend Studio | Google Flow Video Cleanup',
    description:
      'Frame-by-frame browser WebCodecs video cleanup for your own Google Flow Omni & Veo clips. Preserve original resolution, FPS, timestamps, and audio stream copy.',
    keywords:
      'Google Flow video cleanup, AI video cleanup tool, WebCodecs MP4 cleanup, lossless video export, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'video-compressor',
    path: '/video-compressor',
    navLabel: 'Video Compressor',
    title: 'Smart Video Compressor (H.264, H.265, AV1, VP9) – LumaMend Studio',
    description:
      'Compress MP4, MOV, and WebM videos locally using WebCodecs hardware encoding for H.264, H.265, AV1, and VP9 with target bitrate control and original audio.',
    keywords: 'Video compressor, smart video compressor, WebCodecs H265 AV1 compressor, MP4 size reducer, LumaMend Studio',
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
    keywords: 'Video upscaler, AI video upscaler, browser video upscaler, WebCodecs super resolution, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'video-cutter',
    path: '/video-cutter',
    navLabel: 'Video Cutter',
    title: 'Video Cutter, Speed Controller & Frame Extractor – LumaMend Studio',
    description:
      'Trim videos, adjust playback speed with audio sync, rotate/flip orientation, extract HD thumbnails, and export video frame sequences as ZIP locally.',
    keywords: 'video cutter, video trimmer, video speed controller, extract video frames, thumbnail maker, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'video-merger',
    path: '/video-merger',
    navLabel: 'Video Merger',
    title: 'Video Merger Online – Join MP4, MOV & WebM Clips – LumaMend Studio',
    description:
      'Combine and merge multiple video clips sequentially in your browser with automatic canvas aspect fit and synchronized audio tracks.',
    keywords: 'video merger, combine videos online, join mp4 clips, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'video-to-gif',
    path: '/video-to-gif',
    navLabel: 'Video to GIF',
    title: 'Video to GIF Maker Online – MP4 & WebM to GIF – LumaMend Studio',
    description:
      'Convert MP4, MOV, WebM, and MKV clips into crisp animated GIFs locally in your browser with custom trim range, FPS, resolution width, and color palette size.',
    keywords: 'GIF maker, video to GIF, MP4 to GIF converter, WebM to GIF, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'video-to-mp3',
    path: '/video-to-mp3',
    navLabel: 'Video to MP3',
    title: 'Video to MP3 & Audio Extractor (MP3, WAV, AAC, OGG, FLAC) – LumaMend Studio',
    description:
      'Extract audio from videos or convert audio files locally to MP3, WAV, M4A (AAC), OGG (Opus), and FLAC in your browser without uploading files.',
    keywords: 'Video to MP3, extract audio from video, audio extractor, MP4 to MP3, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'upscale-compress',
    path: '/upscale-compress',
    navLabel: 'Upscale + Compress',
    title: 'Upscale + Compress Combined Workflow – LumaMend Studio',
    description:
      'Run AI super-resolution followed immediately by WebP/AVIF format comparison or H.265/AV1 video compression cleanly in your browser.',
    keywords: 'upscale and compress, AI upscale WebP AVIF workflow, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'batch-processor',
    path: '/batch-processor',
    navLabel: 'Batch Processor',
    title: 'Batch Media Processor (Convert, Compress & ZIP) – LumaMend Studio',
    description:
      'Process queues of mixed images and videos locally with sequential memory management, individual progress tracking, retry support, and validated ZIP export.',
    keywords: 'batch media processor, batch image converter, batch video compressor, ZIP export, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'batch',
    path: '/batch-cleanup',
    navLabel: 'Batch Cleanup',
    title: 'Batch Media Cleanup Queue – LumaMend Studio',
    description:
      'Clean multiple authorized AI-generated images and videos locally in a sequential WebCodecs queue and export validated ZIP archives without losing native dimensions.',
    keywords: 'batch media cleanup, online media cleanup, ZIP export, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'metadata-viewer',
    path: '/metadata-viewer',
    navLabel: 'Metadata Viewer',
    title: 'EXIF, Video Codec & Audio Metadata Viewer – LumaMend Studio',
    description:
      'Inspect EXIF camera/GPS headers, ICC profiles, video codecs/FPS/HDR tags, and audio ID3 metadata locally, or strip image EXIF metadata for privacy.',
    keywords: 'EXIF metadata viewer, remove EXIF metadata, video codec inspector, LumaMend Studio',
    changefreq: 'monthly',
    priority: '0.75',
  },
  {
    id: 'background-remover',
    path: '/background-remover',
    navLabel: 'Background Remover',
    title: 'AI Image Background Remover Online (Free & Local) – LumaMend Studio',
    description:
      'Remove backgrounds from portraits, products, and photos locally in your browser using MODNet (Apache-2.0) and BiRefNet Lite (MIT) via WebGPU/WASM.',
    keywords: 'Image background remover, remove background online free, MODNet WebGPU, transparent PNG cutout, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.95',
  },
  {
    id: 'ai-image-enhancer',
    path: '/ai-image-enhancer',
    navLabel: 'AI Image Enhancer',
    title: 'AI Image Enhancer, Denoiser & Photo Restoration – LumaMend Studio',
    description:
      'Restore compressed photos, denoise low-light shots, remove JPEG artifacts, and enhance clarity locally with SPAN 2× and Real-ESRGAN 4× ONNX models.',
    keywords: 'AI image enhancer, AI photo restoration, image denoiser, image sharpener, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'object-cleanup',
    path: '/object-cleanup',
    navLabel: 'AI Object Cleanup',
    title: 'AI Object Cleanup & LaMa Inpainting Tool – LumaMend Studio',
    description:
      'Brush-select unwanted objects, blemishes, or text overlays on authorized images and reconstruct surroundings cleanly using local LaMa ONNX neural inpainting.',
    keywords: 'AI object cleanup, LaMa inpainting online, brush object remover, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'ocr',
    path: '/ocr',
    navLabel: 'OCR Text Extraction',
    title: 'OCR Text Extractor Online (Image to Text) – LumaMend Studio',
    description:
      'Extract copyable text and word confidence JSON locally from images and screenshots in multiple languages powered by Tesseract.js WASM (Apache-2.0).',
    keywords: 'image to text OCR, browser OCR extractor, Tesseract.js online, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'ai-lab',
    path: '/ai-lab',
    navLabel: 'AI Vision Lab',
    title: 'AI Vision Lab – Depth Estimation, Segmentation & Model Cards – LumaMend Studio',
    description:
      'Run monocular depth estimation (Depth Anything V2 Small), panoptic object segmentation (DETR ResNet-50), and inspect open-source ONNX model licenses.',
    keywords: 'depth estimation browser, image segmentation AI, Transformers.js WebGPU, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.8',
  },
  {
    id: 'audio-converter',
    path: '/audio-converter',
    navLabel: 'Audio Converter',
    title: 'Audio Converter, Trimmer, Normalizer & Merger – LumaMend Studio',
    description:
      'Convert MP3, WAV, M4A (AAC), OGG (Opus), and FLAC audio files, trim duration, normalize peak loudness, merge multi-track audio, and inspect metadata locally.',
    keywords: 'audio converter online, MP3 to WAV, WAV to MP3, volume normalizer, audio merger, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.9',
  },
  {
    id: 'audio-compressor',
    path: '/audio-compressor',
    navLabel: 'Audio Compressor',
    title: 'Audio Compressor (MP3, OGG Opus, M4A Target Size) – LumaMend Studio',
    description:
      'Compress audio files with bitrate presets, mono channel downmix, or KB target file size search locally in your browser without losing voice clarity.',
    keywords: 'audio compressor, reduce MP3 size, target audio file size, Opus compressor, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'speech-to-text',
    path: '/speech-to-text',
    navLabel: 'Speech to Text',
    title: 'AI Speech to Text (Local Whisper Audio & Video Transcription) – LumaMend Studio',
    description:
      'Transcribe English speech from MP3, WAV, MP4, MOV, and WebM files into text, SRT, and WebVTT subtitles locally in your browser via Whisper ONNX.',
    keywords: 'speech to text browser, Whisper WebGPU online, video to SRT transcript, audio transcription, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'pdf-tools',
    path: '/pdf-tools',
    navLabel: 'PDF Tools',
    title: 'PDF & Document Tools – Image to PDF & PDF to Images – LumaMend Studio',
    description:
      'Combine PNG, JPG, WebP, TIFF, and SVG images into custom A4/Letter PDFs or render PDF pages to PNG/JPEG/WebP ZIP archives locally in your browser.',
    keywords: 'image to PDF, PDF to images, JPG to PDF online, PDF page extractor, LumaMend Studio',
    changefreq: 'weekly',
    priority: '0.85',
  },
  {
    id: 'settings',
    path: '/settings',
    navLabel: 'Settings',
    title: 'Studio Settings & Browser Diagnostics – LumaMend Studio',
    description:
      'Configure LumaMend Studio image and video export profiles, reconstruction defaults, IndexedDB preferences, and verify browser WebCodecs and WebGPU capabilities.',
    keywords: 'WebCodecs browser compatibility, LumaMend Studio settings, lossless export settings',
    changefreq: 'monthly',
    priority: '0.6',
  },
  {
    id: 'features',
    path: '/features',
    navLabel: 'Features',
    title: 'Features – LumaMend Studio Online Media Toolkit',
    description:
      'Explore LumaMend Studio features: browser-local format conversion, smart compression, AI upscaling, reverse-alpha and LaMa reconstruction, and export validation.',
    keywords:
      'LumaMend Studio features, free online media tools, AI image upscaler, reverse alpha reconstruction, WebCodecs',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'how-it-works',
    path: '/how-it-works',
    navLabel: 'How It Works',
    title: 'How It Works – Local Browser Media Engine | LumaMend Studio',
    description:
      'Learn how LumaMend Studio processes images, videos, and audio directly inside your browser via WebCodecs, WebGPU, ONNX Runtime Web, and Mediabunny.',
    keywords: 'how LumaMend Studio works, client-side media toolkit, reverse-alpha math, WebCodecs',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'image-cleanup-guide',
    path: '/image-cleanup-guide',
    navLabel: 'Image Cleanup Guide',
    title: 'Google Flow Image Cleanup Guide – Lossless PNG & Reconstruction | LumaMend Studio',
    description:
      'Step-by-step guide to cleaning supported visible marks from PNG, JPG, and WebP images locally in LumaMend Studio while preserving native dimensions and ICC profiles.',
    keywords:
      'Google Flow image cleanup guide, AI image cleanup tool, preserve original resolution, lossless PNG',
    changefreq: 'monthly',
    priority: '0.8',
  },
  {
    id: 'video-cleanup-guide',
    path: '/video-cleanup-guide',
    navLabel: 'Video Cleanup Guide',
    title: 'Google Flow Video Cleanup Guide – WebCodecs MP4 Studio | LumaMend Studio',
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
    title: 'Privacy Policy – Client-Side Media Processing | LumaMend Studio',
    description:
      'Transparent privacy policy for LumaMend Studio. Media decoding, conversion, upscaling, and reconstruction happen locally inside your browser without uploading user files.',
    keywords: 'LumaMend Studio privacy policy, client-side media tools, zero uploads',
    changefreq: 'monthly',
    priority: '0.7',
  },
  {
    id: 'faq',
    path: '/faq',
    navLabel: 'FAQ',
    title: 'Frequently Asked Questions – LumaMend Studio',
    description:
      'Answers to common questions about LumaMend Studio supported formats, lossless vs lossy exports, original resolution preservation, audio sync, and WebCodecs support.',
    keywords: 'LumaMend Studio FAQ, WebCodecs support, lossless PNG export, Google Flow cleanup FAQ',
    changefreq: 'monthly',
    priority: '0.7',
  },
  {
    id: 'contact',
    path: '/contact',
    navLabel: 'Contact',
    title: 'Contact & Creator Information – Muhammed Ashad K | LumaMend Studio',
    description:
      'Contact Muhammed Ashad K, creator of LumaMend Studio. Connect via email, website, LinkedIn, Behance, Instagram, Pinterest, or WhatsApp for support and feedback.',
    keywords: 'contact LumaMend Studio, Muhammed Ashad K, LumaMend creator',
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
  if (norm === '/audio-extractor') return 'video-to-mp3';
  if (norm === '/image-to-pdf' || norm === '/pdf-to-images') return 'pdf-tools';
  if (norm === '/extract-frames') return 'video-cutter';
  const found = ROUTE_LIST.find((r) => r.path === norm);
  return found ? found.id : 'home';
}

export function isPublicDocRoute(id: AppRouteId): id is PublicDocRouteId {
  return (PUBLIC_DOC_ROUTE_IDS as string[]).includes(id);
}
