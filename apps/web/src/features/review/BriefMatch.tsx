import type { FindingsSummary } from '@retake/contracts';

export function BriefMatch({
  summary: s,
  onConflicts,
}: {
  summary: FindingsSummary;
  onConflicts: () => void;
}) {
  const percent = (count: number) => Math.round((count / s.applicableCount) * 100);
  const current = s.scorePercentage;
  const potential = s.applicableCount ? percent(s.satisfiedCount + s.failedCount) : null;
  const bars = [
    {
      label: 'Brief match',
      sub: `${s.satisfiedCount} of ${s.applicableCount} requirements met`,
      value: current,
      color: 'bg-accent',
    },
  ];
  if (s.failedCount > 0) {
    bars.push({
      label: 'After fixes',
      sub: `${s.satisfiedCount + s.failedCount} of ${s.applicableCount} requirements met`,
      value: potential,
      color: 'bg-emerald-600 dark:bg-emerald-500',
    });
  }
  return (
    <section
      aria-label="Campaign requirements"
      className="studio-surface rounded-[14px] p-5 space-y-3.5"
    >
      <h2 className="text-[15px] font-semibold tracking-tight text-ink">Requirements</h2>
      {current === null || !s.applicableCount ? (
        <p className="text-[14px] text-secondary">No requirements apply to this video.</p>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {bars.map((b) => (
              <div key={b.label} className={bars.length === 1 ? 'sm:col-span-2' : ''}>
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[13px] font-medium text-secondary">{b.label}</h3>
                  <span className="text-[12px] text-muted tabular-nums">{b.sub}</span>
                </div>
                <p className="text-[30px] leading-tight font-semibold tracking-tight text-ink tabular-nums my-1.5">
                  {b.value}%
                </p>
                <div aria-hidden className="bg-subtle border border-line-subtle h-2 rounded-full overflow-hidden">
                  <div
                    className={'h-full rounded-full transition-[width] duration-300 ' + b.color}
                    style={{ width: b.value + '%' }}
                  />
                </div>
              </div>
            ))}
          </div>
          {(s.failedCount > 0 || s.uncertainCount > 0 || s.mandatoryUnresolvedCount > 0) && (
            <div className="flex flex-wrap items-center gap-2 pt-1">
              {s.failedCount > 0 && (
                <span className="inline-flex items-center rounded-md bg-[var(--danger-subtle)] border border-[var(--danger-border)] px-2.5 py-1 text-[12px] font-medium text-[var(--danger-text)] tabular-nums">
                  {s.failedCount} need changes ({percent(s.failedCount)}%)
                </span>
              )}
              {s.uncertainCount > 0 && (
                <span className="inline-flex items-center rounded-md bg-[var(--warning-subtle)] border border-[var(--warning-border)] px-2.5 py-1 text-[12px] font-medium text-[var(--warning-text)] tabular-nums">
                  {s.uncertainCount} to verify ({percent(s.uncertainCount)}%)
                </span>
              )}
              {s.mandatoryUnresolvedCount > 0 && (
                <span className="inline-flex items-center rounded-md bg-subtle border border-line-subtle px-2.5 py-1 text-[12px] font-medium text-ink">
                  Resolve the remaining mandatory items
                </span>
              )}
            </div>
          )}
        </>
      )}
      {s.hasIncompleteEvidence && (
        <p className="text-[12px] text-[var(--warning-text)]">
          Some video sections could not be checked automatically.
        </p>
      )}
      {s.unresolvedSpeechConflicts > 0 && (
        <button
          type="button"
          onClick={onConflicts}
          className="inline-flex min-h-[36px] items-center text-[13px] font-medium text-accent-text hover:underline"
        >
          Review disputed wording
        </button>
      )}
    </section>
  );
}
