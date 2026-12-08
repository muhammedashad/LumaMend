import * as React from 'react';
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronRight,
  Crop,
  Eye,
  FileArchive,
  FileImage,
  FileText,
  FileVideo,
  Film,
  Globe,
  Home,
  Layers,
  Lock,
  Mail,
  Menu,
  Mic,
  Minimize2,
  Mountain,
  Music,
  ScanText,
  Scissors,
  Settings,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { validateImageFile } from '@/engine/imagePipeline';
import { validateVideoFile } from '@/engine/videoPipeline';
import {
  DEFAULT_PREFERENCES,
  addRecentHistoryEntry,
  loadPreferences,
  loadRecentHistory,
  savePreferences,
  type LumaMendPreferences,
  type RecentJobEntry,
} from '@/lib/storage';
import {
  PUBLIC_DOC_ROUTE_IDS,
  ROUTE_MAP,
  isPublicDocRoute,
  pathToRouteId,
  resolveSiteOrigin,
  type AppRouteId,
} from '@/seo/routes';
import { HomeDashboard } from '@/views/HomeDashboard';
import { PublicContentView } from '@/views/PublicContentView';
import { Badge } from '@/components/ui/badge';
import { TooltipProvider } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

const LazyImageCleanerView = React.lazy(() =>
  import('@/views/ImageCleanerView').then((m) => ({ default: m.ImageCleanerView }))
);
const LazyVideoCleanerView = React.lazy(() =>
  import('@/views/VideoCleanerView').then((m) => ({ default: m.VideoCleanerView }))
);
const LazyBatchCleanupView = React.lazy(() =>
  import('@/views/BatchCleanupView').then((m) => ({ default: m.BatchCleanupView }))
);
const LazySettingsView = React.lazy(() =>
  import('@/views/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const LazyImageUpscalerView = React.lazy(() =>
  import('@/views/ImageUpscalerView').then((m) => ({ default: m.ImageUpscalerView }))
);
const LazyVideoUpscalerView = React.lazy(() =>
  import('@/views/VideoUpscalerView').then((m) => ({ default: m.VideoUpscalerView }))
);
const LazyImageCompressorView = React.lazy(() =>
  import('@/views/ImageCompressorView').then((m) => ({ default: m.ImageCompressorView }))
);
const LazyVideoCompressorView = React.lazy(() =>
  import('@/views/VideoCompressorView').then((m) => ({ default: m.VideoCompressorView }))
);
const LazyUpscaleCompressView = React.lazy(() =>
  import('@/views/UpscaleCompressView').then((m) => ({ default: m.UpscaleCompressView }))
);
const LazyFormatConverterView = React.lazy(() =>
  import('@/views/FormatConverterView').then((m) => ({ default: m.FormatConverterView }))
);
const LazyImageConverterView = React.lazy(() =>
  import('@/views/ImageConverterView').then((m) => ({ default: m.ImageConverterView }))
);
const LazyImageResizerView = React.lazy(() =>
  import('@/views/ImageResizerView').then((m) => ({ default: m.ImageResizerView }))
);
const LazyVideoConverterView = React.lazy(() =>
  import('@/views/VideoConverterView').then((m) => ({ default: m.VideoConverterView }))
);
const LazyVideoCutterView = React.lazy(() =>
  import('@/views/VideoCutterView').then((m) => ({ default: m.VideoCutterView }))
);
const LazyVideoMergerView = React.lazy(() =>
  import('@/views/VideoMergerView').then((m) => ({ default: m.VideoMergerView }))
);
const LazyVideoToGifView = React.lazy(() =>
  import('@/views/VideoToGifView').then((m) => ({ default: m.VideoToGifView }))
);
const LazyAudioExtractorView = React.lazy(() =>
  import('@/views/AudioExtractorView').then((m) => ({ default: m.AudioExtractorView }))
);
const LazyMetadataViewerView = React.lazy(() =>
  import('@/views/MetadataViewerView').then((m) => ({ default: m.MetadataViewerView }))
);
const LazyUniversalBatchView = React.lazy(() =>
  import('@/views/UniversalBatchView').then((m) => ({ default: m.UniversalBatchView }))
);
const LazyBackgroundRemoverView = React.lazy(() =>
  import('@/views/BackgroundRemoverView').then((m) => ({ default: m.BackgroundRemoverView }))
);
const LazyObjectCleanupView = React.lazy(() =>
  import('@/views/ObjectCleanupView').then((m) => ({ default: m.ObjectCleanupView }))
);
const LazyOcrExtractorView = React.lazy(() =>
  import('@/views/OcrExtractorView').then((m) => ({ default: m.OcrExtractorView }))
);
const LazyAiImageEnhancerView = React.lazy(() =>
  import('@/views/AiImageEnhancerView').then((m) => ({ default: m.AiImageEnhancerView }))
);
const LazyAiVisionLabView = React.lazy(() =>
  import('@/views/AiVisionLabView').then((m) => ({ default: m.AiVisionLabView }))
);
const LazyAudioConverterView = React.lazy(() =>
  import('@/views/AudioConverterView').then((m) => ({ default: m.AudioConverterView }))
);
const LazyAudioCompressorView = React.lazy(() =>
  import('@/views/AudioCompressorView').then((m) => ({ default: m.AudioCompressorView }))
);
const LazySpeechToTextView = React.lazy(() =>
  import('@/views/SpeechToTextView').then((m) => ({ default: m.SpeechToTextView }))
);
const LazyPdfToolsView = React.lazy(() =>
  import('@/views/PdfToolsView').then((m) => ({ default: m.PdfToolsView }))
);

const STUDIO_MOUNTABLE_IDS = new Set<AppRouteId>([
  'image',
  'video',
  'batch',
  'batch-processor',
  'settings',
  'image-upscaler',
  'video-upscaler',
  'image-compressor',
  'video-compressor',
  'upscale-compress',
  'format-converter',
  'image-converter',
  'image-resizer',
  'video-converter',
  'video-cutter',
  'video-merger',
  'video-to-gif',
  'video-to-mp3',
  'metadata-viewer',
  'background-remover',
  'ai-image-enhancer',
  'object-cleanup',
  'ocr',
  'ai-lab',
  'audio-converter',
  'audio-compressor',
  'speech-to-text',
  'pdf-tools',
  'gemini-watermark-cleanup',
  'google-flow-cleanup',
]);

interface SidebarNavEntry {
  id: AppRouteId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}

interface SidebarCategory {
  key: string;
  title: string;
  items: SidebarNavEntry[];
}

const SIDEBAR_CATEGORIES: SidebarCategory[] = [
  {
    key: 'image-studio',
    title: 'IMAGE STUDIO',
    items: [
      { id: 'image-converter', label: 'Image Converter', icon: ArrowLeftRight },
      { id: 'image-compressor', label: 'Image Compressor', icon: Minimize2 },
      { id: 'image-resizer', label: 'Image Resizer & Crop', icon: Crop },
      { id: 'image-upscaler', label: 'Image Upscaler', icon: Sparkles },
      { id: 'background-remover', label: 'Background Remover', icon: Wand2 },
      { id: 'image', label: 'Image Cleaner', icon: FileImage, badge: 'Core' },
      { id: 'gemini-watermark-cleanup', label: 'Gemini Sparkle Cleaner', icon: Sparkles, badge: 'V3' },
      { id: 'google-flow-cleanup', label: 'Google Flow Cleanup', icon: Wand2 },
    ],
  },
  {
    key: 'video-studio',
    title: 'VIDEO STUDIO',
    items: [
      { id: 'video-converter', label: 'Video Converter', icon: ArrowLeftRight },
      { id: 'video-compressor', label: 'Video Compressor', icon: FileArchive },
      { id: 'video-upscaler', label: 'Video Upscaler', icon: FileVideo },
      { id: 'video-cutter', label: 'Video Cutter & Speed', icon: Scissors },
      { id: 'video-merger', label: 'Video Merger', icon: Layers },
      { id: 'video-to-gif', label: 'Video to GIF', icon: Film },
      { id: 'video', label: 'Video Cleaner', icon: FileVideo, badge: 'Core' },
    ],
  },
  {
    key: 'audio-studio',
    title: 'AUDIO STUDIO',
    items: [
      { id: 'audio-converter', label: 'Audio Converter & Trim', icon: ArrowLeftRight },
      { id: 'audio-compressor', label: 'Audio Compressor', icon: Minimize2 },
      { id: 'video-to-mp3', label: 'Audio Extractor', icon: Music },
      { id: 'speech-to-text', label: 'Speech to Text', icon: Mic },
    ],
  },
  {
    key: 'ai-lab',
    title: 'AI LAB',
    items: [
      { id: 'ai-image-enhancer', label: 'AI Image Enhancer', icon: Sparkles },
      { id: 'background-remover', label: 'Background Removal', icon: Wand2 },
      { id: 'object-cleanup', label: 'AI Object Cleanup', icon: Wand2 },
      { id: 'ocr', label: 'OCR Text Extraction', icon: ScanText },
      { id: 'ai-lab', label: 'Depth & Segmentation', icon: Mountain },
    ],
  },
  {
    key: 'tools',
    title: 'TOOLS & BATCH',
    items: [
      { id: 'format-converter', label: 'Format Converter', icon: Wand2, badge: 'All' },
      { id: 'pdf-tools', label: 'PDF Tools', icon: FileText },
      { id: 'upscale-compress', label: 'Upscale + Compress', icon: Sparkles },
      { id: 'batch-processor', label: 'Batch Processor', icon: Layers },
      { id: 'batch', label: 'Batch Cleanup', icon: Layers },
      { id: 'metadata-viewer', label: 'Metadata Viewer', icon: Eye },
      { id: 'settings', label: 'Settings', icon: Settings },
    ],
  },
];

interface FooterSocialLink {
  id: string;
  label: string;
  href: string;
  renderIcon: () => React.ReactNode;
}

const CREATOR_SOCIAL_LINKS: FooterSocialLink[] = [
  {
    id: 'whatsapp',
    label: 'WhatsApp',
    href: 'https://wa.me/918590956012',
    renderIcon: () => (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
        <path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L4 20l1.1-4.3A8.5 8.5 0 1 1 21 11.5Z" />
        <path d="M9.5 9.2c.2-.5.5-.5.7-.5h.5c.2 0 .4.1.5.4l.6 1.5c.1.2 0 .4-.1.6l-.4.5c.6 1 1.4 1.8 2.4 2.4l.5-.4c.2-.1.4-.2.6-.1l1.5.6c.3.1.4.3.4.5v.5c0 .2 0 .5-.5.7-.6.3-1.8.4-3.6-.5-1.8-.9-3.2-2.3-4.1-4.1-.9-1.8-.8-3-.5-3.6Z" />
      </svg>
    ),
  },
  {
    id: 'instagram',
    label: 'Instagram',
    href: 'https://www.instagram.com/as.hxd/',
    renderIcon: () => (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
        <rect width="18" height="18" x="3" y="3" rx="5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.3" cy="6.7" r="0.8" fill="currentColor" stroke="none" />
      </svg>
    ),
  },
  {
    id: 'pinterest',
    label: 'Pinterest',
    href: 'https://in.pinterest.com/muhammedashad2005/',
    renderIcon: () => (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
        <circle cx="12" cy="12" r="9" />
        <path d="M10 17.5 11.8 11" />
        <path d="M9.5 13.5c-.4-1.3.4-4 2.8-4 2.2 0 3.2 1.6 2.9 3.6-.3 1.7-1.6 2.8-2.9 2.4-.6-.2-.9-.7-.8-1.2" />
      </svg>
    ),
  },
  {
    id: 'linkedin',
    label: 'LinkedIn',
    href: 'https://www.linkedin.com/in/muhammed-ashad-79a329388/',
    renderIcon: () => (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="3" />
        <path d="M8 11v5" />
        <path d="M8 8v.01" />
        <path d="M12 16v-5" />
        <path d="M16 16v-3a2 2 0 0 0-4 0" />
      </svg>
    ),
  },
  {
    id: 'behance',
    label: 'Behance',
    href: 'https://www.behance.net/muhammedashad',
    renderIcon: () => (
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-3.5 w-3.5" aria-hidden="true">
        <path d="M3 7h5a2.5 2.5 0 0 1 0 5H3V7Z" />
        <path d="M3 12h5.5a2.5 2.5 0 0 1 0 5H3v-5Z" />
        <path d="M14.5 8.5h4" />
        <path d="M20.5 14a3.5 3.5 0 1 1-1.1-2.6h-5.8" />
      </svg>
    ),
  },
  {
    id: 'email',
    label: 'Email',
    href: 'mailto:muhammedashad2005@gmail.com',
    renderIcon: () => <Mail className="h-3.5 w-3.5" aria-hidden="true" />,
  },
  {
    id: 'website',
    label: 'Website',
    href: 'https://www.muhammedashad.com/',
    renderIcon: () => <Globe className="h-3.5 w-3.5" aria-hidden="true" />,
  },
];

interface AppProps {
  initialRoute?: AppRouteId;
  isSsr?: boolean;
}

export function App({ initialRoute, isSsr = false }: AppProps = {}) {
  const [activePage, setActivePage] = React.useState<AppRouteId>(() => {
    if (initialRoute) return initialRoute;
    if (typeof window !== 'undefined') {
      return pathToRouteId(window.location.pathname);
    }
    return 'home';
  });
  const [mountedStudios, setMountedStudios] = React.useState<Record<string, boolean>>(() => {
    const startId =
      initialRoute ?? (typeof window !== 'undefined' ? pathToRouteId(window.location.pathname) : 'home');
    return STUDIO_MOUNTABLE_IDS.has(startId) ? { [startId]: true } : {};
  });
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);
  const [collapsedGroups, setCollapsedGroups] = React.useState<Record<string, boolean>>({});

  const [preferences, setPreferences] =
    React.useState<LumaMendPreferences>(DEFAULT_PREFERENCES);
  const [recentJobs, setRecentJobs] = React.useState<RecentJobEntry[]>([]);

  const [pendingImages, setPendingImages] = React.useState<File[]>([]);
  const [pendingVideo, setPendingVideo] = React.useState<File | null>(null);
  const [pendingBatch, setPendingBatch] = React.useState<File[]>([]);

  const navigateTo = React.useCallback((route: AppRouteId, pushHistory = true) => {
    setActivePage(route);
    if (STUDIO_MOUNTABLE_IDS.has(route)) {
      setMountedStudios((prev) => (prev[route] ? prev : { ...prev, [route]: true }));
    }
    if (pushHistory && typeof window !== 'undefined') {
      const targetPath = ROUTE_MAP[route].path;
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ route }, '', targetPath);
      }
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, []);

  React.useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      navigateTo(pathToRouteId(window.location.pathname), false);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [navigateTo]);

  React.useEffect(() => {
    if (typeof document === 'undefined') return;
    const meta = ROUTE_MAP[activePage] ?? ROUTE_MAP.home;
    document.title = meta.title;
    const setMeta = (selector: string, content: string) => {
      const el = document.querySelector(selector);
      if (el) el.setAttribute('content', content);
    };
    setMeta('meta[name="description"]', meta.description);
    setMeta('meta[property="og:title"]', meta.title);
    setMeta('meta[property="og:description"]', meta.description);
    setMeta('meta[name="twitter:title"]', meta.title);
    setMeta('meta[name="twitter:description"]', meta.description);
    const canonicalHref = `${resolveSiteOrigin()}${meta.path === '/' ? '/' : meta.path}`;
    setMeta('meta[property="og:url"]', canonicalHref);
    const canonEl = document.querySelector('link[rel="canonical"]');
    if (canonEl) canonEl.setAttribute('href', canonicalHref);
  }, [activePage]);

  React.useEffect(() => {
    void loadPreferences().then(async (prefs) => {
      setPreferences(prefs);
      if (prefs.saveRecentHistory) {
        const stored = await loadRecentHistory();
        setRecentJobs(stored);
      }
    });
  }, []);

  const handleUpdatePreferences = (next: LumaMendPreferences) => {
    setPreferences(next);
    void savePreferences(next);
  };

  const handleJobCompleted = React.useCallback(
    (entry: RecentJobEntry) => {
      setRecentJobs((prev) => [entry, ...prev].slice(0, 20));
      if (preferences.saveRecentHistory) {
        void addRecentHistoryEntry(entry);
      }
    },
    [preferences.saveRecentHistory]
  );

  const handleRouteFiles = (files: File[]) => {
    const images = files.filter((f) => validateImageFile(f).valid);
    const videos = files.filter((f) => validateVideoFile(f).valid);

    if (videos.length === 1 && images.length === 0 && files.length === 1) {
      setPendingVideo(videos[0]);
      navigateTo('video');
      return;
    }
    if (images.length >= 1 && videos.length === 0 && images.length === files.length) {
      setPendingImages(images);
      navigateTo('image');
      return;
    }
    setPendingBatch(files);
    navigateTo('batch');
  };

  const toggleGroup = (key: string) => {
    setCollapsedGroups((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const SidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div className="space-y-4">
        {/* Brand Header */}
        <div className="flex items-center gap-3 px-2 pt-1">
          <img
            src="/lumamend-mark.svg"
            alt="LUMAMEND STUDIO logo"
            className="h-9 w-9 rounded-xl shadow-[0_0_20px_-6px_rgba(139,92,246,0.7)]"
          />
          <div className="min-w-0">
            <span className="block text-sm font-bold tracking-wider text-[#F8F8FC] truncate">
              LUMAMEND STUDIO
            </span>
            <span className="block text-[10px] text-[#9999AA] truncate">
              Everything Your Media Needs.
            </span>
          </div>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Main Navigation" className="space-y-3">
          <button
            type="button"
            onClick={() => {
              navigateTo('home');
              setMobileMenuOpen(false);
            }}
            className={cn(
              'flex min-h-[44px] lg:min-h-0 w-full items-center gap-3 rounded-xl px-3 py-2 text-sm font-medium transition-all cursor-pointer',
              activePage === 'home'
                ? 'bg-gradient-to-r from-[#8B5CF6]/20 to-[#6D7CFF]/10 text-[#F8F8FC] border border-[#8B5CF6]/40 shadow-[0_0_20px_-10px_rgba(139,92,246,0.75)]'
                : 'text-[#9999AA] border border-transparent hover:bg-[#191924]/70 hover:text-[#F8F8FC]'
            )}
          >
            <Home className={cn('h-4 w-4', activePage === 'home' ? 'text-[#8B5CF6]' : 'text-[#9999AA]')} />
            Home
          </button>

          {SIDEBAR_CATEGORIES.map((cat) => {
            const isCollapsed = Boolean(collapsedGroups[cat.key]);
            return (
              <div key={cat.key} className="space-y-1 border-t border-[#292938]/70 pt-2.5">
                <button
                  type="button"
                  aria-expanded={!isCollapsed}
                  onClick={() => toggleGroup(cat.key)}
                  className="flex min-h-[36px] lg:min-h-0 w-full items-center justify-between px-3 py-1 text-[10px] font-semibold uppercase tracking-wider text-[#9999AA] hover:text-[#F8F8FC] cursor-pointer"
                >
                  <span>{cat.title}</span>
                  {isCollapsed ? (
                    <ChevronRight className="h-3.5 w-3.5" />
                  ) : (
                    <ChevronDown className="h-3.5 w-3.5" />
                  )}
                </button>
                {!isCollapsed &&
                  cat.items.map((item) => {
                    const Icon = item.icon;
                    const isActive = activePage === item.id;
                    return (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          navigateTo(item.id);
                          setMobileMenuOpen(false);
                        }}
                        className={cn(
                          'flex min-h-[44px] lg:min-h-0 w-full items-center justify-between rounded-xl px-3 py-2 text-xs font-medium transition-all cursor-pointer',
                          isActive
                            ? 'bg-gradient-to-r from-[#8B5CF6]/20 to-[#6D7CFF]/10 text-[#F8F8FC] border border-[#8B5CF6]/40 shadow-[0_0_20px_-10px_rgba(139,92,246,0.75)]'
                            : 'text-[#9999AA] border border-transparent hover:bg-[#191924]/70 hover:text-[#F8F8FC]'
                        )}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Icon
                            className={cn(
                              'h-4 w-4 shrink-0',
                              isActive ? 'text-[#8B5CF6]' : 'text-[#9999AA]'
                            )}
                          />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.badge && (
                          <Badge variant="default" className="px-1.5 py-0 text-[10px] shrink-0">
                            {item.badge}
                          </Badge>
                        )}
                      </button>
                    );
                  })}
              </div>
            );
          })}
        </nav>
      </div>

      {/* Privacy & Free Policy Pill */}
      <div className="space-y-3 pt-4">
        <div className="rounded-2xl border border-[#292938] bg-[#0d0d14] p-3.5 text-xs space-y-1.5">
          <div className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
            <Lock className="h-3.5 w-3.5 text-emerald-400" />
            Local Browser Engine
          </div>
          <p className="text-[11px] leading-relaxed text-[#9999AA]">
            Zero server uploads. No accounts, credits, or subscriptions. Powered by WebCodecs, WebGPU &amp; ONNX.
          </p>
        </div>
      </div>
    </div>
  );

  const hasMountedStudio = Object.values(mountedStudios).some(Boolean);

  return (
    <TooltipProvider>
      <div className="lumamend-grid-bg min-h-screen flex flex-col lg:flex-row bg-[#09090D] text-[#F8F8FC]">
        {/* Mobile Header */}
        <header className="sticky top-0 z-40 flex items-center justify-between gap-2 border-b border-[#292938] bg-[#12121A]/95 px-3 py-2.5 backdrop-blur lg:hidden">
          <div className="flex items-center gap-2 min-w-0">
            <img src="/lumamend-mark.svg" alt="LUMAMEND STUDIO" className="h-7 w-7 shrink-0 rounded-lg" />
            <span className="text-sm font-bold tracking-wider truncate">LUMAMEND STUDIO</span>
            <Badge variant="default" className="hidden sm:inline-flex text-[10px] truncate max-w-[140px]">
              {ROUTE_MAP[activePage]?.navLabel}
            </Badge>
          </div>
          <button
            type="button"
            aria-label="Toggle navigation menu"
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen((v) => !v)}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-[#292938] bg-[#191924] text-[#F8F8FC]"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm lg:hidden"
            onClick={() => setMobileMenuOpen(false)}
          >
            <aside
              className="h-full w-[min(86vw,18rem)] overflow-y-auto border-r border-[#292938] bg-[#12121A]"
              onClick={(e) => e.stopPropagation()}
            >
              {SidebarContent}
            </aside>
          </div>
        )}

        {/* Desktop Sidebar */}
        <aside className="hidden lg:sticky lg:top-0 lg:block lg:h-screen lg:w-68 lg:shrink-0 lg:overflow-y-auto lg:border-r lg:border-[#292938] lg:bg-[#12121A]/85 lg:backdrop-blur-xl">
          {SidebarContent}
        </aside>

        {/* Main Workspace + Footer */}
        <div className="flex min-h-screen flex-1 flex-col min-w-0 pb-16 lg:pb-0">
          <main className="mx-auto w-full max-w-[1380px] flex-1 min-w-0 px-3 py-4 sm:px-6 sm:py-6 lg:px-8 lg:py-8">
            {activePage === 'home' && (
              <HomeDashboard
                recentJobs={recentJobs}
                onNavigate={navigateTo}
                onRouteFiles={handleRouteFiles}
              />
            )}

            {isPublicDocRoute(activePage) && (
              <PublicContentView routeId={activePage} onNavigate={navigateTo} />
            )}

            {isSsr && activePage !== 'home' && !isPublicDocRoute(activePage) && (
              <article className="space-y-4 rounded-3xl border border-[#292938] bg-[#12121A]/90 p-7 sm:p-10">
                <nav aria-label="Breadcrumb" className="text-xs text-[#9999AA]">
                  <a href="/" className="hover:underline">Home</a> /{' '}
                  <span>{ROUTE_MAP[activePage]?.navLabel}</span>
                </nav>
                <h1 className="text-3xl font-bold tracking-tight text-[#F8F8FC]">
                  {ROUTE_MAP[activePage]?.navLabel}
                </h1>
                <p className="max-w-2xl text-base text-[#9999AA]">
                  {ROUTE_MAP[activePage]?.description}
                </p>
                <p className="text-xs text-emerald-400">
                  100% browser-based processing in LumaMend Studio — free with zero uploads or accounts.
                </p>
              </article>
            )}

            {!isSsr && hasMountedStudio && (
              <React.Suspense
                fallback={
                  <div className="rounded-2xl border border-[#292938] bg-[#12121A] p-8 text-center text-sm text-[#9999AA]">
                    Loading studio workspace...
                  </div>
                }
              >
                {mountedStudios.image && (
                  <div className={activePage === 'image' ? 'block' : 'hidden'}>
                    <LazyImageCleanerView
                      preferences={preferences}
                      pendingFiles={pendingImages}
                      onConsumePendingFiles={() => setPendingImages([])}
                      onJobCompleted={handleJobCompleted}
                    />
                  </div>
                )}

                {mountedStudios['gemini-watermark-cleanup'] && (
                  <div className={activePage === 'gemini-watermark-cleanup' ? 'block' : 'hidden'}>
                    <LazyImageCleanerView
                      preferences={preferences}
                      pendingFiles={pendingImages}
                      onConsumePendingFiles={() => setPendingImages([])}
                      onJobCompleted={handleJobCompleted}
                      defaultVariantOverride="gemini-sparkle"
                      customHeading={{
                        title: 'Google Gemini Visible Sparkle Cleanup',
                        subtitle:
                          'Multiscale 4-point corner sparkle detector with low-confidence mask preview guard, texture reconstruction, and non-destructive SynthID/C2PA preservation.',
                      }}
                    />
                  </div>
                )}

                {mountedStudios['google-flow-cleanup'] && (
                  <div className={activePage === 'google-flow-cleanup' ? 'block' : 'hidden'}>
                    <LazyImageCleanerView
                      preferences={preferences}
                      pendingFiles={pendingImages}
                      onConsumePendingFiles={() => setPendingImages([])}
                      onJobCompleted={handleJobCompleted}
                      defaultVariantOverride="auto"
                      customHeading={{
                        title: 'Google Flow Omni & Veo Cleanup',
                        subtitle:
                          'Dedicated browser reverse-alpha reconstruction for Flow Omni, Omni Flash, and Veo images with zero server upload and lossless PNG export.',
                      }}
                    />
                  </div>
                )}

                {mountedStudios.video && (
                  <div className={activePage === 'video' ? 'block' : 'hidden'}>
                    <LazyVideoCleanerView
                      preferences={preferences}
                      pendingFile={pendingVideo}
                      onConsumePendingFile={() => setPendingVideo(null)}
                      onJobCompleted={handleJobCompleted}
                    />
                  </div>
                )}

                {mountedStudios.batch && (
                  <div className={activePage === 'batch' ? 'block' : 'hidden'}>
                    <LazyBatchCleanupView
                      preferences={preferences}
                      pendingFiles={pendingBatch}
                      onConsumePendingFiles={() => setPendingBatch([])}
                      onJobCompleted={handleJobCompleted}
                    />
                  </div>
                )}

                {mountedStudios['batch-processor'] && (
                  <div className={activePage === 'batch-processor' ? 'block' : 'hidden'}>
                    <LazyUniversalBatchView />
                  </div>
                )}

                {mountedStudios.settings && (
                  <div className={activePage === 'settings' ? 'block' : 'hidden'}>
                    <LazySettingsView
                      preferences={preferences}
                      onUpdatePreferences={handleUpdatePreferences}
                      onHistoryCleared={() => setRecentJobs([])}
                    />
                  </div>
                )}

                {mountedStudios['image-upscaler'] && (
                  <div className={activePage === 'image-upscaler' ? 'block' : 'hidden'}>
                    <LazyImageUpscalerView />
                  </div>
                )}

                {mountedStudios['video-upscaler'] && (
                  <div className={activePage === 'video-upscaler' ? 'block' : 'hidden'}>
                    <LazyVideoUpscalerView />
                  </div>
                )}

                {mountedStudios['image-compressor'] && (
                  <div className={activePage === 'image-compressor' ? 'block' : 'hidden'}>
                    <LazyImageCompressorView />
                  </div>
                )}

                {mountedStudios['video-compressor'] && (
                  <div className={activePage === 'video-compressor' ? 'block' : 'hidden'}>
                    <LazyVideoCompressorView />
                  </div>
                )}

                {mountedStudios['upscale-compress'] && (
                  <div className={activePage === 'upscale-compress' ? 'block' : 'hidden'}>
                    <LazyUpscaleCompressView />
                  </div>
                )}

                {mountedStudios['format-converter'] && (
                  <div className={activePage === 'format-converter' ? 'block' : 'hidden'}>
                    <LazyFormatConverterView />
                  </div>
                )}

                {mountedStudios['image-converter'] && (
                  <div className={activePage === 'image-converter' ? 'block' : 'hidden'}>
                    <LazyImageConverterView />
                  </div>
                )}

                {mountedStudios['image-resizer'] && (
                  <div className={activePage === 'image-resizer' ? 'block' : 'hidden'}>
                    <LazyImageResizerView />
                  </div>
                )}

                {mountedStudios['video-converter'] && (
                  <div className={activePage === 'video-converter' ? 'block' : 'hidden'}>
                    <LazyVideoConverterView />
                  </div>
                )}

                {mountedStudios['video-cutter'] && (
                  <div className={activePage === 'video-cutter' ? 'block' : 'hidden'}>
                    <LazyVideoCutterView />
                  </div>
                )}

                {mountedStudios['video-merger'] && (
                  <div className={activePage === 'video-merger' ? 'block' : 'hidden'}>
                    <LazyVideoMergerView />
                  </div>
                )}

                {mountedStudios['video-to-gif'] && (
                  <div className={activePage === 'video-to-gif' ? 'block' : 'hidden'}>
                    <LazyVideoToGifView />
                  </div>
                )}

                {mountedStudios['video-to-mp3'] && (
                  <div className={activePage === 'video-to-mp3' ? 'block' : 'hidden'}>
                    <LazyAudioExtractorView />
                  </div>
                )}

                {mountedStudios['metadata-viewer'] && (
                  <div className={activePage === 'metadata-viewer' ? 'block' : 'hidden'}>
                    <LazyMetadataViewerView />
                  </div>
                )}

                {mountedStudios['background-remover'] && (
                  <div className={activePage === 'background-remover' ? 'block' : 'hidden'}>
                    <LazyBackgroundRemoverView />
                  </div>
                )}

                {mountedStudios['ai-image-enhancer'] && (
                  <div className={activePage === 'ai-image-enhancer' ? 'block' : 'hidden'}>
                    <LazyAiImageEnhancerView />
                  </div>
                )}

                {mountedStudios['object-cleanup'] && (
                  <div className={activePage === 'object-cleanup' ? 'block' : 'hidden'}>
                    <LazyObjectCleanupView />
                  </div>
                )}

                {mountedStudios.ocr && (
                  <div className={activePage === 'ocr' ? 'block' : 'hidden'}>
                    <LazyOcrExtractorView />
                  </div>
                )}

                {mountedStudios['ai-lab'] && (
                  <div className={activePage === 'ai-lab' ? 'block' : 'hidden'}>
                    <LazyAiVisionLabView />
                  </div>
                )}

                {mountedStudios['audio-converter'] && (
                  <div className={activePage === 'audio-converter' ? 'block' : 'hidden'}>
                    <LazyAudioConverterView />
                  </div>
                )}

                {mountedStudios['audio-compressor'] && (
                  <div className={activePage === 'audio-compressor' ? 'block' : 'hidden'}>
                    <LazyAudioCompressorView />
                  </div>
                )}

                {mountedStudios['speech-to-text'] && (
                  <div className={activePage === 'speech-to-text' ? 'block' : 'hidden'}>
                    <LazySpeechToTextView />
                  </div>
                )}

                {mountedStudios['pdf-tools'] && (
                  <div className={activePage === 'pdf-tools' ? 'block' : 'hidden'}>
                    <LazyPdfToolsView />
                  </div>
                )}
              </React.Suspense>
            )}
          </main>

          {/* Mandatory Footer */}
          <footer className="border-t border-[#292938] bg-[#0c0c12]/90 px-4 py-4 sm:px-6 text-xs text-[#9999AA]">
            <div className="mx-auto flex max-w-[1380px] flex-col gap-3 min-w-0">
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#292938]/60 pb-2.5 text-[11px]">
                {PUBLIC_DOC_ROUTE_IDS.map((docId) => {
                  const meta = ROUTE_MAP[docId];
                  return (
                    <a
                      key={docId}
                      href={meta.path}
                      onClick={(e) => {
                        e.preventDefault();
                        navigateTo(docId);
                      }}
                      className="inline-flex min-h-[36px] sm:min-h-0 items-center text-[#9999AA] hover:text-[#F8F8FC] hover:underline"
                    >
                      {meta.navLabel}
                    </a>
                  );
                })}
              </div>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div className="space-y-0.5 min-w-0">
                  <p className="font-medium text-[#F8F8FC]">
                    © 2026 LumaMend Studio. Built by Muhammed Ashad K.
                  </p>
                  <p>All-in-One Free Online Media Toolkit.</p>
                  <p className="text-[11px] text-[#9999AA]/80">
                    Independent software. Not affiliated with or endorsed by Google.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  {CREATOR_SOCIAL_LINKS.map((item) => (
                    <a
                      key={item.id}
                      href={item.href}
                      target={item.href.startsWith('mailto:') ? undefined : '_blank'}
                      rel={item.href.startsWith('mailto:') ? undefined : 'noopener noreferrer'}
                      aria-label={item.label}
                      title={item.label}
                      className="inline-flex min-h-[44px] min-w-[44px] sm:min-h-0 sm:min-w-0 h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-lg border border-[#292938] bg-[#12121A] text-[#9999AA] transition-colors hover:border-[#8B5CF6]/55 hover:bg-[#191924] hover:text-[#F8F8FC]"
                    >
                      {item.renderIcon()}
                    </a>
                  ))}
                </div>
              </div>
            </div>
          </footer>

          {/* Mobile Quick Action Bar */}
          <nav
            aria-label="Mobile Quick Navigation"
            className="fixed bottom-0 inset-x-0 z-30 grid grid-cols-4 border-t border-[#292938] bg-[#12121A]/95 backdrop-blur-md lg:hidden"
          >
            {(
              [
                { id: 'home', label: 'Home', icon: Home },
                { id: 'format-converter', label: 'Convert', icon: ArrowLeftRight },
                { id: 'image', label: 'Clean', icon: Sparkles },
              ] as const
            ).map((tab) => {
              const TabIcon = tab.icon;
              const active = activePage === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    navigateTo(tab.id);
                    setMobileMenuOpen(false);
                  }}
                  className={cn(
                    'flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium transition-colors',
                    active ? 'text-[#F8F8FC] bg-[#8B5CF6]/15' : 'text-[#9999AA]'
                  )}
                >
                  <TabIcon className={cn('h-4 w-4', active ? 'text-[#8B5CF6]' : 'text-[#9999AA]')} />
                  <span className="truncate max-w-full">{tab.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="flex min-h-[52px] flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium text-[#9999AA]"
            >
              <Menu className="h-4 w-4" />
              <span>Tools</span>
            </button>
          </nav>
        </div>
      </div>
    </TooltipProvider>
  );
}

export default App;
