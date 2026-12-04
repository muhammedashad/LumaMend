import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const badgeVariants = cva(
  'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium tracking-wide transition-colors',
  {
    variants: {
      variant: {
        default: 'border-[#8B5CF6]/40 bg-[#8B5CF6]/15 text-[#D8C7FF]',
        secondary: 'border-[#292938] bg-[#191924] text-[#9999AA]',
        blue: 'border-[#6D7CFF]/40 bg-[#6D7CFF]/15 text-[#C3CAFF]',
        success: 'border-emerald-500/35 bg-emerald-500/12 text-emerald-300',
        warning: 'border-amber-500/35 bg-amber-500/12 text-amber-300',
        danger: 'border-rose-500/35 bg-rose-500/12 text-rose-300',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  }
);

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

export function Badge({ className, variant, ...props }: BadgeProps) {
  return <span className={cn(badgeVariants({ variant }), className)} {...props} />;
}
