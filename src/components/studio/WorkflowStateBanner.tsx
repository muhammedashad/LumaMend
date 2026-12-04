import { AlertCircle, CheckCircle2, Loader2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';

export type StudioWorkflowState =
  | 'IDLE'
  | 'FILE UPLOADED'
  | 'VALIDATING'
  | 'PROCESSING'
  | 'FINALIZING'
  | 'READY TO DOWNLOAD'
  | 'ERROR';

interface WorkflowStateBannerProps {
  state: StudioWorkflowState;
  detail?: string;
}

export function WorkflowStateBanner({ state, detail }: WorkflowStateBannerProps) {
  const variant =
    state === 'READY TO DOWNLOAD'
      ? 'success'
      : state === 'ERROR'
        ? 'danger'
        : state === 'PROCESSING' || state === 'FINALIZING' || state === 'VALIDATING'
          ? 'blue'
          : 'secondary';

  const isBusy =
    state === 'VALIDATING' || state === 'PROCESSING' || state === 'FINALIZING';

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#292938] bg-[#12121A]/90 px-4 py-2.5 text-xs">
      <div className="flex items-center gap-2.5">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[#9999AA]">
          Pipeline State
        </span>
        <Badge variant={variant} className="font-mono text-[11px]">
          {isBusy && <Loader2 className="h-3 w-3 animate-spin" />}
          {state === 'READY TO DOWNLOAD' && <CheckCircle2 className="h-3 w-3" />}
          {state === 'ERROR' && <AlertCircle className="h-3 w-3" />}
          {state}
        </Badge>
      </div>
      {detail && <span className="text-[#9999AA]">{detail}</span>}
    </div>
  );
}
