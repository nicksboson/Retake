import { Check, FileText, LoaderCircle } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';

export function BriefProgress({
  step,
  file,
  percent,
  cancel,
}: {
  step: 0 | 1 | 2;
  file?: string;
  percent?: number;
  cancel?: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    panel.current?.scrollIntoView?.({ block: 'center' });
  }, []);
  const labels = [
    file?.toLowerCase().endsWith('.pdf') ? 'Understanding PDF' : 'Understanding your brief',
    'Extracting key points',
    'Formatting requirements',
  ];
  return (
    <section
      ref={panel}
      className="mx-auto max-w-lg studio-surface rounded-[18px] p-6 sm:p-10"
    >
      <div className="mx-auto mb-5 grid size-14 place-items-center rounded-xl bg-accent-subtle text-accent-text border border-[var(--accent-border)]">
        <FileText size={26} />
      </div>
      <h2 role="status" className="text-center text-[22px] font-semibold tracking-tight text-ink">
        {labels[step]}
      </h2>
      <p className="mt-1.5 truncate text-center text-[13px] text-secondary">
        {file || 'Preparing your checklist'}
      </p>
      <ol className="mt-7 space-y-4 border-t border-line-subtle pt-6">
        {labels.map((label, i) => (
          <li
            key={i}
            aria-current={step === i ? 'step' : undefined}
            className={
              'flex items-center gap-3 text-[14px] ' +
              (i === step ? 'font-semibold text-accent-text' : 'text-secondary')
            }
          >
            {i < step ? (
              <Check size={18} className="text-[var(--success-text)] shrink-0" />
            ) : i === step ? (
              <LoaderCircle size={18} className="motion-safe:animate-spin shrink-0" />
            ) : (
              <span className="m-0.5 size-4 rounded-full border border-line-strong shrink-0" />
            )}
            <span>{label}</span>
            {i === 0 && step === 0 && percent !== undefined && percent < 100 && (
              <span className="ml-auto text-[12px] text-muted tabular-nums">
                {percent}% uploaded
              </span>
            )}
          </li>
        ))}
      </ol>
      {cancel ? (
        <button
          type="button"
          onClick={cancel}
          className="mt-5 min-h-[44px] w-full rounded-[10px] text-[14px] font-medium text-accent-text hover:bg-subtle transition-colors"
        >
          Cancel upload
        </button>
      ) : null}
    </section>
  );
}
