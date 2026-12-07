import * as React from 'react';
import {
  FileArchive,
  FileImage,
  FileVideo,
  Globe,
  Home,
  Layers,
  Lock,
  Mail,
  Menu,
  Minimize2,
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
import { HomeDashboard, type NavPage } from '@/views/HomeDashboard';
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

const STUDIO_MOUNTABLE_IDS = new Set<AppRouteId>([
  'image',
  'video',
  'batch',
  'settings',
  'image-upscaler',
  'video-upscaler',
  'image-compressor',
  'video-compressor',
  'upscale-compress',
]);

const NAV_ITEMS: Array<{
  id: NavPage;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}> = [
  { id: 'home', label: 'Home', icon: Home },
  { id: 'image', label: 'Image Cleaner', icon: FileImage },
  { id: 'video', label: 'Video Cleaner', icon: FileVideo, badge: 'Core' },
  { id: 'batch', label: 'Batch Cleanup', icon: Layers },
  { id: 'settings', label: 'Settings', icon: Settings },
];

const MEDIA_ENHANCEMENT_NAV_ITEMS: Array<{
  id: AppRouteId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  badge?: string;
}> = [
  { id: 'image-upscaler', label: 'Image Upscaler', icon: Sparkles },
  { id: 'video-upscaler', label: 'Video Upscaler', icon: FileVideo },
  { id: 'image-compressor', label: 'Image Compressor', icon: Minimize2 },
  { id: 'video-compressor', label: 'Video Compressor', icon: FileArchive },
  { id: 'upscale-compress', label: 'Upscale + Compress', icon: Wand2, badge: 'New' },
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
    const startId = initialRoute ?? (typeof window !== 'undefined' ? pathToRouteId(window.location.pathname) : 'home');
    return STUDIO_MOUNTABLE_IDS.has(startId) ? { [startId]: true } : {};
  });
  const [mobileMenuOpen, setMobileMenuOpen] = React.useState(false);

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

  const SidebarContent = (
    <div className="flex h-full flex-col justify-between p-4">
      <div className="space-y-6">
        {/* Brand Header */}
        <div className="flex items-center gap-3 px-2 pt-1">
          <img
            src="/lumamend-mark.svg"
            alt="LUMAMEND logo"
            className="h-9 w-9 rounded-xl shadow-[0_0_20px_-6px_rgba(139,92,246,0.7)]"
          />
          <div>
            <span className="block text-base font-bold tracking-wider text-[#F8F8FC]">
              LUMAMEND
            </span>
            <span className="block text-[11px] text-[#9999AA]">
              Clean Frames. Preserve the Original.
            </span>
          </div>
        </div>

        {/* Navigation Links */}
        <nav aria-label="Main Navigation" className="space-y-4">
          <div className="space-y-1">
            {NAV_ITEMS.map((item) => {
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
                    'flex min-h-[44px] lg:min-h-0 w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium transition-all cursor-pointer',
                    isActive
                      ? 'bg-gradient-to-r from-[#8B5CF6]/20 to-[#6D7CFF]/10 text-[#F8F8FC] border border-[#8B5CF6]/40 shadow-[0_0_20px_-10px_rgba(139,92,246,0.75)]'
                      : 'text-[#9999AA] border border-transparent hover:bg-[#191924]/70 hover:text-[#F8F8FC]'
                  )}
                >
                  <span className="flex items-center gap-3">
                    <Icon
                      className={cn(
                        'h-4 w-4',
                        isActive ? 'text-[#8B5CF6]' : 'text-[#9999AA]'
                      )}
                    />
                    {item.label}
                  </span>
                  {item.badge && (
                    <Badge variant="blue" className="px-1.5 py-0 text-[10px]">
                      {item.badge}
                    </Badge>
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-1 border-t border-[#292938]/70 pt-3">
            <span className="block px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#9999AA]">
              MEDIA ENHANCEMENT
            </span>
            {MEDIA_ENHANCEMENT_NAV_ITEMS.map((item) => {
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
                    'flex min-h-[44px] lg:min-h-0 w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium transition-all cursor-pointer',
                    isActive
                      ? 'bg-gradient-to-r from-[#8B5CF6]/20 to-[#6D7CFF]/10 text-[#F8F8FC] border border-[#8B5CF6]/40 shadow-[0_0_20px_-10px_rgba(139,92,246,0.75)]'
                      : 'text-[#9999AA] border border-transparent hover:bg-[#191924]/70 hover:text-[#F8F8FC]'
                  )}
                >
                  <span className="flex items-center gap-3">
                    <Icon
                      className={cn(
                        'h-4 w-4',
                        isActive ? 'text-[#8B5CF6]' : 'text-[#9999AA]'
                      )}
                    />
                    {item.label}
                  </span>
                  {item.badge && (
                    <Badge variant="default" className="px-1.5 py-0 text-[10px]">
                      {item.badge}
                    </Badge>
                  )}
                </button>
              );
            })}
          </div>
        </nav>
      </div>

      {/* Privacy & Free Policy Pill */}
      <div className="space-y-3">
        <div className="rounded-2xl border border-[#292938] bg-[#0d0d14] p-3.5 text-xs space-y-1.5">
          <div className="flex items-center gap-1.5 font-medium text-[#F8F8FC]">
            <Lock className="h-3.5 w-3.5 text-emerald-400" />
            Local Browser Engine
          </div>
          <p className="text-[11px] leading-relaxed text-[#9999AA]">
            Zero server uploads. No accounts, credits, or subscriptions. Hardware-accelerated via WebCodecs &amp; Canvas.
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
            <img src="/lumamend-mark.svg" alt="LUMAMEND" className="h-7 w-7 shrink-0 rounded-lg" />
            <span className="text-sm font-bold tracking-wider truncate">LUMAMEND</span>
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
            <div className={activePage === 'home' ? 'block' : 'hidden'}>
              <HomeDashboard
                recentJobs={recentJobs}
                onNavigate={navigateTo}
                onRouteFiles={handleRouteFiles}
              />
            </div>

            {isPublicDocRoute(activePage) && (
              <PublicContentView routeId={activePage} onNavigate={navigateTo} />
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
                    © 2026 LUMAMEND. All Rights Reserved.
                  </p>
                  <p>Created &amp; Developed by Muhammed Ashad K.</p>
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
                { id: 'video-upscaler', label: 'AI Video', icon: FileVideo },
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
