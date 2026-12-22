import { DeleteCampaign } from './DeleteCampaign';
import { useQuery } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, FileText, FolderOpen, Plus, Search, Sparkles, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { MagicBentoCard } from '@/components/ui/MagicBento';
import { useOptionalBilling } from '@/features/billing/BillingContext';
import { apiClient } from '@/lib/api-client';
import { formatShortDate } from '@/lib/format';

type StatusFilter = 'all' | 'ready' | 'pending';

const WORKFLOW_OVERVIEW = [
  {
    step: '01',
    title: 'Add the brief',
    detail: 'Upload PDF, DOCX, or TXT, or paste campaign deliverables.',
  },
  {
    step: '02',
    title: 'Confirm checklist',
    detail: 'Review extracted rules, timing targets, and mandatory items.',
  },
  {
    step: '03',
    title: 'Analyze creator video',
    detail: 'Check spoken audio, on-screen text, and visuals against rules.',
  },
  {
    step: '04',
    title: 'Send clear feedback',
    detail: 'Turn approved findings and notes into a structured creator email.',
  },
];

export function CampaignsListPage() {
  const billing = useOptionalBilling();
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: ['campaigns'],
    queryFn: () => apiClient.listCampaigns(),
  });
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const items = useMemo(() => data?.items ?? [], [data]);
  const readyCount = useMemo(() => items.filter((c) => Boolean(c.currentBrief)).length, [items]);
  const pendingCount = items.length - readyCount;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((campaign) => {
      if (statusFilter === 'ready' && !campaign.currentBrief) return false;
      if (statusFilter === 'pending' && campaign.currentBrief) return false;
      if (!q) return true;
      return (
        campaign.title.toLowerCase().includes(q) ||
        (campaign.brandName ?? '').toLowerCase().includes(q)
      );
    });
  }, [items, query, statusFilter]);

  const filters: Array<{ id: StatusFilter; label: string; count: number }> = [
    { id: 'all', label: 'All', count: items.length },
    { id: 'ready', label: 'Brief ready', count: readyCount },
    { id: 'pending', label: 'Needs brief', count: pendingCount },
  ];

  return (
    <div className="w-full space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-line-subtle pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-ink">
              Campaigns
            </h1>
            {!isLoading && !error && items.length > 0 ? (
              <span className="inline-flex items-center rounded-md bg-subtle px-2 py-0.5 text-[12px] font-medium text-secondary tabular-nums border border-line-subtle">
                {items.length}
              </span>
            ) : null}
          </div>
          <p className="text-[14px] text-secondary">
            Manage briefs, review creator video cuts, and prepare client-ready feedback.
          </p>
        </div>

        {!isLoading && !error && items.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              to="/campaigns/new"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-[var(--accent)] text-[var(--accent-foreground)] shadow-sm hover:bg-[var(--accent-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)]"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              New campaign
            </Link>
          </div>
        ) : null}
      </header>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-[116px] rounded-[14px] border border-line-subtle bg-surface animate-pulse"
            />
          ))}
        </div>
      ) : null}

      {error ? (
        <Alert
          tone="error"
          title="Could not load campaigns"
          actions={
            <Button variant="secondary" onClick={() => void refetch()}>
              Try again
            </Button>
          }
        >
          <p>{error instanceof Error ? error.message : 'Unexpected error loading campaigns.'}</p>
        </Alert>
      ) : null}

      {!isLoading && !error && items.length === 0 ? (
        <section className="studio-surface rounded-[14px] overflow-hidden grid grid-cols-1 lg:grid-cols-12">
          <div className="p-6 sm:p-8 lg:p-10 lg:col-span-7 flex flex-col justify-between gap-6 border-b lg:border-b-0 lg:border-r border-line-subtle">
            <div className="space-y-3 max-w-xl">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-accent-subtle text-accent-text border border-[var(--accent-border)]">
                <FolderOpen className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-[20px] font-semibold tracking-tight text-ink">
                Start your first campaign review
              </h2>
              <p className="text-[14px] leading-relaxed text-secondary">
                Upload a campaign brief document or paste deliverables directly. Retake extracts a
                structured checklist, checks creator MP4 cuts against every requirement, and helps
                you draft accurate revision emails.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                to="/campaigns/new"
                className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 rounded-[10px] text-[14px] font-medium bg-[var(--accent)] text-[var(--accent-foreground)] shadow-sm hover:bg-[var(--accent-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-surface)]"
              >
                Create first campaign
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Link>
              {billing ? (
                <Button
                  type="button"
                  variant="secondary"
                  disabled={billing.isLaunchingSample}
                  onClick={() => void billing.launchSample()}
                >
                  <Sparkles className="h-4 w-4" aria-hidden="true" />
                  {billing.isLaunchingSample ? 'Opening sample…' : 'Try free sample (no quota)'}
                </Button>
              ) : null}
            </div>
          </div>

          <div className="bg-subtle p-6 sm:p-8 lg:p-10 lg:col-span-5 space-y-4">
            <p className="text-[12px] font-semibold uppercase tracking-wider text-muted">
              Review workflow
            </p>
            <ol className="divide-y divide-line-subtle">
              {WORKFLOW_OVERVIEW.map((item) => (
                <li key={item.step} className="py-3 first:pt-0 last:pb-0 flex items-start gap-3">
                  <span className="mt-0.5 font-mono text-[12px] font-semibold text-accent-text tabular-nums">
                    {item.step}
                  </span>
                  <div className="space-y-0.5">
                    <p className="text-[14px] font-medium text-ink">{item.title}</p>
                    <p className="text-[13px] text-secondary">{item.detail}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>
      ) : null}

      {!isLoading && !error && items.length > 0 ? (
        <div className="space-y-5">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div
              role="group"
              aria-label="Filter campaigns by brief status"
              className="inline-flex w-fit flex-wrap items-center rounded-[10px] border border-line-subtle bg-subtle p-1 gap-1"
            >
              {filters.map((f) => {
                const active = statusFilter === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={active}
                    onClick={() => setStatusFilter(f.id)}
                    className={`studio-filter inline-flex min-h-[44px] lg:min-h-[36px] items-center gap-1.5 rounded-[8px] px-3 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                      active
                        ? 'font-semibold'
                        : 'text-[var(--text-secondary)]'
                    }`}
                  >
                    <span>{f.label}</span>
                    <span className="text-[12px] text-muted tabular-nums">{f.count}</span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-80">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search campaigns or brands…"
                aria-label="Search campaigns"
                className="studio-input w-full min-h-[44px] rounded-[10px] pl-9 pr-10 text-[14px]"
              />
              {query ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={() => setQuery('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted hover:bg-subtle hover:text-ink"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>

          {filtered.length === 0 ? (
            <div className="studio-surface rounded-[14px] p-10 text-center space-y-2">
              <p className="text-[15px] font-medium text-ink">No matching campaigns</p>
              <p className="text-[13px] text-secondary">
                Try clearing your search filter or switching status view.
              </p>
            </div>
          ) : (
            <ul className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map((campaign) => {
                const hasBrief = Boolean(campaign.currentBrief);
                return (
                  <li key={campaign.id} className="group">
                    <MagicBentoCard
                      radius={16}
                      spotlightRadius={280}
                      clickEffect
                      contentClassName="justify-between"
                    >
                      <Link
                        to={
                          campaign.currentBriefId
                            ? `/campaigns/${campaign.id}/briefs/${campaign.currentBriefId}`
                            : `/campaigns/${campaign.id}`
                        }
                        className="flex-1 p-5 space-y-3 rounded-t-[16px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 space-y-1">
                            <h2 className="truncate text-[16px] font-semibold tracking-tight text-ink group-hover:text-white transition-colors">
                              {campaign.title}
                            </h2>
                            {campaign.brandName ? (
                              <p className="truncate text-[13px] text-secondary">
                                {campaign.brandName}
                              </p>
                            ) : null}
                          </div>
                          <ArrowRight
                            className="h-4 w-4 shrink-0 text-muted mt-1 transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-white"
                            aria-hidden="true"
                          />
                        </div>

                        <div className="flex items-center gap-2 pt-1">
                          <span
                            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[12px] font-medium border ${
                              hasBrief
                                ? 'bg-[var(--success-subtle)] text-[var(--success-text)] border-[var(--success-border)]'
                                : 'bg-subtle text-secondary border-line-subtle'
                            }`}
                          >
                            {hasBrief ? (
                              <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                            ) : (
                              <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            {hasBrief ? 'Brief saved' : 'Needs brief'}
                          </span>
                        </div>
                      </Link>

                      <div className="flex items-center justify-between gap-2 border-t border-line-subtle px-5 py-2.5 text-[12px] text-muted tabular-nums">
                        <span>Updated {formatShortDate(campaign.updatedAt)}</span>
                        <DeleteCampaign campaign={campaign} />
                      </div>
                    </MagicBentoCard>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
