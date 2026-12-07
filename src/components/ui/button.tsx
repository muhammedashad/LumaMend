import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#8B5CF6] focus-visible:ring-offset-2 focus-visible:ring-offset-[#09090D] disabled:pointer-events-none disabled:opacity-45 cursor-pointer',
  {
    variants: {
      variant: {
        default:
          'bg-gradient-to-r from-[#8B5CF6] to-[#6D7CFF] text-[#F8F8FC] shadow-[0_0_24px_-6px_rgba(139,92,246,0.65)] hover:brightness-110 active:scale-[0.99]',
        secondary:
          'bg-[#191924] text-[#F8F8FC] border border-[#292938] hover:border-[#3c3c52] hover:bg-[#1f1f2d]',
        outline:
          'border border-[#292938] bg-transparent text-[#F8F8FC] hover:bg-[#191924] hover:border-[#8B5CF6]/50',
        ghost: 'text-[#9999AA] hover:text-[#F8F8FC] hover:bg-[#191924]/80',
        destructive:
          'bg-rose-500/15 text-rose-300 border border-rose-500/35 hover:bg-rose-500/25',
      },
      size: {
        default: 'min-h-[44px] lg:min-h-0 lg:h-10 px-4 py-2',
        sm: 'min-h-[44px] lg:min-h-0 lg:h-8 rounded-md px-3 py-2 lg:py-0 text-xs',
        lg: 'h-11 rounded-xl px-6 text-sm font-semibold',
        icon: 'min-h-[44px] min-w-[44px] lg:min-h-0 lg:min-w-0 lg:h-9 lg:w-9',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
);
Button.displayName = 'Button';
