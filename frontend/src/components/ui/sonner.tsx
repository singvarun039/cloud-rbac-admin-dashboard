import type { CSSProperties } from 'react';
import { Toaster as Sonner, type ToasterProps } from 'sonner';

// Sonner's default richColors text is under the WCAG AA 4.5:1 contrast ratio on its
// tinted backgrounds, so darker text colors replace them (Tailwind 800/700 shades).
const accessibleRichColors = {
  '--success-text': '#166534',
  '--error-text': '#b91c1c',
  '--warning-text': '#92400e',
  '--info-text': '#1e40af',
} as CSSProperties;

// Renders the globally styled toast container.
export function Toaster({ style, ...props }: ToasterProps) {
  return (
    <Sonner
      toastOptions={{
        classNames: {
          toast: 'border border-slate-200 bg-white text-slate-900 shadow-lg shadow-slate-900/10',
          description: 'text-slate-600',
          actionButton: 'bg-slate-900 text-white',
          cancelButton: 'bg-slate-100 text-slate-900',
        },
      }}
      style={{ ...accessibleRichColors, ...style }}
      {...props}
    />
  );
}
