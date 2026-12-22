import { Check, ChevronRight } from 'lucide-react';
import { Link } from 'react-router-dom';

const WORKFLOW_STEPS = ['Brief', 'Requirements', 'Video', 'Review'] as const;

export type WorkflowStep = (typeof WORKFLOW_STEPS)[number];

export interface StepProgressProps {
  current?: WorkflowStep;
  campaignId?: string;
  briefId?: string;
  canAccessRequirements?: boolean;
  isRequirementsConfirmed?: boolean;
}

export function StepProgress({
  current = 'Brief',
  campaignId,
  briefId,
  canAccessRequirements = false,
  isRequirementsConfirmed = false,
}: StepProgressProps) {
  const currentIndex = WORKFLOW_STEPS.indexOf(current);

  const getStepHref = (step: WorkflowStep): string | null => {
    if (!campaignId || !briefId) return null;
    if (step === 'Brief') {
      return `/campaigns/${campaignId}/briefs/${briefId}`;
    }
    if (step === 'Requirements' && canAccessRequirements) {
      return `/campaigns/${campaignId}/briefs/${briefId}/requirements`;
    }
    if (step === 'Video' && isRequirementsConfirmed) {
      return `/campaigns/${campaignId}/briefs/${briefId}/video`;
    }
    return null;
  };

  return (
    <nav aria-label="Campaign workflow steps" className="border-b border-line-subtle pb-3">
      <ol className="flex flex-wrap items-center gap-y-1.5 gap-x-1 sm:gap-x-2 text-[13px] font-medium">
        {WORKFLOW_STEPS.map((step, index) => {
          const isCurrent = index === currentIndex;
          const isPast = index < currentIndex;
          const href = !isCurrent ? getStepHref(step) : null;
          const isVideoEnabled = step === 'Video' && isRequirementsConfirmed;
          const isDone = isPast || isVideoEnabled;

          const indicator = (
            <span
              aria-hidden="true"
              className={`inline-flex h-5 w-5 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums transition-colors ${
                isCurrent
                  ? 'bg-accent text-[var(--accent-foreground)]'
                  : isDone
                    ? 'bg-[var(--success-subtle)] text-[var(--success-text)] border border-[var(--success-border)]'
                    : 'bg-subtle text-muted border border-line-subtle'
              }`}
            >
              {isDone && !isCurrent ? <Check className="h-3 w-3" /> : index + 1}
            </span>
          );

          const labelClass = isCurrent
            ? 'text-ink font-semibold'
            : isDone
              ? 'text-secondary hover:text-ink'
              : 'text-muted';

          return (
            <li key={step} className="flex items-center gap-1 sm:gap-2">
              {href ? (
                <Link
                  to={href}
                  className={`inline-flex min-h-[44px] lg:min-h-[36px] items-center gap-2 rounded-lg px-2 py-1 transition-colors hover:bg-subtle focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${labelClass}`}
                >
                  {indicator}
                  <span>{step}</span>
                </Link>
              ) : (
                <span className={`inline-flex min-h-[44px] lg:min-h-[36px] items-center gap-2 px-2 py-1 ${labelClass}`}>
                  {indicator}
                  <span
                    aria-current={isCurrent ? 'step' : undefined}
                    aria-disabled={step === 'Video' && !isRequirementsConfirmed ? 'true' : undefined}
                  >
                    {step}
                  </span>
                </span>
              )}
              {index < WORKFLOW_STEPS.length - 1 ? (
                <ChevronRight
                  className="h-3.5 w-3.5 text-muted shrink-0"
                  aria-hidden="true"
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
