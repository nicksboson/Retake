import { LoaderCircle } from 'lucide-react';
import type { ReactNode } from 'react';

export function AnalysisProgress({
  matching = false,
  children,
}: {
  matching?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center gap-5 text-center">
      <div role="status" className="flex w-full flex-col items-center gap-4">
        <LoaderCircle aria-hidden className="h-10 w-10 text-accent-text motion-safe:animate-spin" />
        <p className="text-[13px] font-medium text-secondary">Step {matching ? 2 : 1} of 2</p>
        <h1 className="text-[24px] font-semibold tracking-tight text-ink">
          {matching ? 'Matching video to requirements' : 'Analyzing video'}
        </h1>
        <div aria-hidden className="flex w-52 gap-2">
          <span className="h-1.5 flex-1 rounded-full bg-accent" />
          <span
            className={
              'h-1.5 flex-1 rounded-full ' + (matching ? 'bg-accent' : 'bg-line-subtle')
            }
          />
        </div>
      </div>
      {children}
    </div>
  );
}
