import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, i);
  return `${value.toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.round(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const hrs = Math.floor(mins / 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins % 60).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function buildCleanedFilename(originalName: string, forceExtension?: string): string {
  const dotIdx = originalName.lastIndexOf('.');
  const base = dotIdx > 0 ? originalName.slice(0, dotIdx) : originalName;
  const origExt = dotIdx > 0 ? originalName.slice(dotIdx + 1) : '';
  const ext = forceExtension ? forceExtension.replace(/^\./, '') : origExt || 'png';
  const cleanBase = base.endsWith('_cleaned') ? base : `${base}_cleaned`;
  return `${cleanBase}.${ext}`;
}

/**
 * Triggers a reliable browser file download from a validated non-empty Blob,
 * appending the anchor element to the DOM and delaying URL revocation so browsers
 * never truncate or cancel large media downloads.
 */
export function triggerValidatedDownload(blob: Blob, filename: string): void {
  if (!blob || blob.size === 0) {
    throw new Error(`Cannot download "${filename}": generated file Blob is empty (0 bytes).`);
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.rel = 'noopener';
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  window.setTimeout(() => {
    anchor.remove();
  }, 500);
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 60_000);
}
