import * as React from 'react';
import { UploadCloud, FileImage, FileVideo, AlertCircle } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';

interface DropzoneProps {
  accept: string;
  multiple?: boolean;
  title: string;
  subtitle: string;
  formatsLabel: string;
  modeIcon?: 'mixed' | 'image' | 'video';
  error?: string | null;
  compact?: boolean;
  onFilesSelected: (files: File[]) => void;
  extraAction?: React.ReactNode;
}

export function Dropzone({
  accept,
  multiple = true,
  title,
  subtitle,
  formatsLabel,
  modeIcon = 'mixed',
  error,
  compact = false,
  onFilesSelected,
  extraAction,
}: DropzoneProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = React.useState(false);

  const handleFiles = (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    onFilesSelected(Array.from(fileList));
  };

  return (
    <div className="space-y-3">
      <div
        role="button"
        tabIndex={0}
        onClick={() => inputRef.current?.click()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(true);
        }}
        onDragLeave={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setIsDragging(false);
          handleFiles(e.dataTransfer.files);
        }}
        className={cn(
          'group relative flex flex-col items-center justify-center rounded-2xl border border-dashed text-center transition-all duration-200 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6]',
          compact ? 'px-6 py-7' : 'px-8 py-14',
          isDragging
            ? 'border-[#8B5CF6] bg-[#8B5CF6]/10 shadow-[0_0_40px_-12px_rgba(139,92,246,0.55)]'
            : 'border-[#292938] bg-[#12121A]/70 hover:border-[#8B5CF6]/60 hover:bg-[#191924]/70'
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept={accept}
          multiple={multiple}
          className="hidden"
          onChange={(e) => {
            handleFiles(e.target.files);
            e.target.value = '';
          }}
        />

        <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#292938] bg-[#191924] text-[#8B5CF6] shadow-inner transition-transform duration-200 group-hover:scale-105">
          {modeIcon === 'image' ? (
            <FileImage className="h-6 w-6" />
          ) : modeIcon === 'video' ? (
            <FileVideo className="h-6 w-6 text-[#6D7CFF]" />
          ) : (
            <UploadCloud className="h-6 w-6" />
          )}
        </div>

        <p className="text-base font-semibold text-[#F8F8FC]">{title}</p>
        <p className="mt-1 max-w-md text-sm text-[#9999AA]">{subtitle}</p>

        <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
          <Button
            type="button"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              inputRef.current?.click();
            }}
          >
            Select {multiple ? 'Files' : 'File'}
          </Button>
          {extraAction && (
            <div onClick={(e) => e.stopPropagation()}>{extraAction}</div>
          )}
        </div>

        <p className="mt-4 font-mono text-[11px] uppercase tracking-wider text-[#9999AA]/80">
          {formatsLabel} • Processed 100% locally in your browser
        </p>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-sm text-rose-200">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}
    </div>
  );
}
