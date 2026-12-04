import type { ImageExportFormat } from '@/engine/imagePipeline';
import type {
  BackgroundSurfaceType,
  ColorBlendingSpace,
  ReconstructionQualityMode,
  WatermarkVariantId,
} from '@/engine/types';

export type VideoQualityPreference = 'lossless-if-supported' | 'visually-lossless-high' | 'match-source';
export type VideoContainerPreference = 'preserve-or-mp4' | 'mp4' | 'webm';

export interface LumaMendPreferences {
  defaultVariant: WatermarkVariantId;
  defaultBlendingSpace: ColorBlendingSpace;
  defaultImageFormat: ImageExportFormat;
  videoQualityPreference: VideoQualityPreference;
  videoContainerPreference: VideoContainerPreference;
  defaultEdgeDeringing: number;
  preserveAudioPassthrough: boolean;
  saveRecentHistory: boolean;
  defaultReconstructionQuality: ReconstructionQualityMode;
  defaultEdgeRemoval: number;
  defaultTextureMatching: number;
  defaultMaskExpansion: number;
  defaultBackgroundType: BackgroundSurfaceType;
}

export const DEFAULT_PREFERENCES: LumaMendPreferences = {
  defaultVariant: 'auto',
  defaultBlendingSpace: 'srgb',
  defaultImageFormat: 'image/png',
  videoQualityPreference: 'lossless-if-supported',
  videoContainerPreference: 'preserve-or-mp4',
  defaultEdgeDeringing: 0,
  preserveAudioPassthrough: true,
  saveRecentHistory: false,
  defaultReconstructionQuality: 'high',
  defaultEdgeRemoval: 75,
  defaultTextureMatching: 80,
  defaultMaskExpansion: 2,
  defaultBackgroundType: 'auto',
};

export interface RecentJobEntry {
  id: string;
  filename: string;
  outputFilename: string;
  mediaKind: 'image' | 'video';
  dimensions: string;
  variantName: string;
  qualityStatus: string;
  processedAt: number;
  sizeBytes: number;
}

const DB_NAME = 'lumamend_local_db';
const DB_VERSION = 1;
const PREFS_STORE = 'preferences';
const HISTORY_STORE = 'history';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PREFS_STORE)) {
        db.createObjectStore(PREFS_STORE);
      }
      if (!db.objectStoreNames.contains(HISTORY_STORE)) {
        db.createObjectStore(HISTORY_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function loadPreferences(): Promise<LumaMendPreferences> {
  try {
    const db = await openDb();
    return await new Promise<LumaMendPreferences>((resolve) => {
      const tx = db.transaction(PREFS_STORE, 'readonly');
      const req = tx.objectStore(PREFS_STORE).get('settings');
      req.onsuccess = () => {
        resolve({ ...DEFAULT_PREFERENCES, ...(req.result || {}) });
      };
      req.onerror = () => resolve(DEFAULT_PREFERENCES);
    });
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export async function savePreferences(prefs: LumaMendPreferences): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PREFS_STORE, 'readwrite');
      tx.objectStore(PREFS_STORE).put(prefs, 'settings');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    // Graceful no-op in restricted privacy modes
  }
}

export async function loadRecentHistory(): Promise<RecentJobEntry[]> {
  try {
    const db = await openDb();
    return await new Promise<RecentJobEntry[]>((resolve) => {
      const tx = db.transaction(HISTORY_STORE, 'readonly');
      const req = tx.objectStore(HISTORY_STORE).getAll();
      req.onsuccess = () => {
        const items = (req.result as RecentJobEntry[]) || [];
        items.sort((a, b) => b.processedAt - a.processedAt);
        resolve(items.slice(0, 20));
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function addRecentHistoryEntry(entry: RecentJobEntry): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HISTORY_STORE, 'readwrite');
      tx.objectStore(HISTORY_STORE).put(entry);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // No-op
  }
}

export async function clearRecentHistory(): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(HISTORY_STORE, 'readwrite');
      tx.objectStore(HISTORY_STORE).clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // No-op
  }
}
