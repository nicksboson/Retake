import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import type { ReactNode } from 'react';

export interface AlertProps {
  tone: 'error' | 'success' | 'info';
  title: string;
  children: ReactNode;
  actions?: ReactNode;
  id?: string;
}

export function Alert({ tone, title, children, actions, id }: AlertProps) {
  const styles =
    tone === 'error'
      ? 'border-[var(--danger-border)] bg-[var(--danger-subtle)]'
      : tone === 'success'
        ? 'border-[var(--success-border)] bg-[var(--success-subtle)]'
        : 'border-line-subtle bg-subtle';

  const icon =
    tone === 'error' ? (
      <AlertCircle
        className="h-5 w-5 shrink-0 text-[var(--danger-text)] mt-0.5"
        aria-hidden="true"
      />
    ) : tone === 'success' ? (
      <CheckCircle2
        className="h-5 w-5 shrink-0 text-[var(--success-text)] mt-0.5"
        aria-hidden="true"
      />
    ) : (
      <Info className="h-5 w-5 shrink-0 text-accent-text mt-0.5" aria-hidden="true" />
    );

  return (
    <div
      id={id}
      role={tone === 'error' ? 'alert' : 'status'}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      className={`rounded-xl border p-4 ${styles}`}
    >
      <div className="flex items-start gap-3">
        {icon}
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="text-[14px] font-semibold leading-snug text-ink">{title}</p>
          <div className="text-[13px] leading-relaxed text-secondary">{children}</div>
          {actions ? <div className="flex flex-wrap items-center gap-2 pt-1.5">{actions}</div> : null}
        </div>
      </div>
    </div>
  );
}
