import { DeleteCampaign } from './DeleteCampaign';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, Plus, Sparkles } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { StepProgress } from '@/components/ui/StepProgress';
import { BriefIntakeForm } from '@/features/briefs/BriefIntakeForm';
import { BriefViewer } from '@/features/briefs/BriefViewer';
import { apiClient, createIdempotencyKey } from '@/lib/api-client';

export function CampaignDetailPage() {
  const { id: campaignId = '', briefId: routeBriefId } = useParams<{
    id: string;
    briefId?: string;
  }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [showNewRevisionForm, setShowNewRevisionForm] = useState(false);
  const [isStartingExtraction, setIsStartingExtraction] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);

  const campaignQuery = useQuery({
    queryKey: ['campaign', campaignId],
    queryFn: () => apiClient.getCampaign(campaignId),
    enabled: campaignId.length > 0,
  });

  const targetBriefId = routeBriefId ?? campaignQuery.data?.campaign.currentBriefId ?? null;

  const briefQuery = useQuery({
    queryKey: ['brief', targetBriefId],
    queryFn: () => apiClient.getBrief(targetBriefId!),
    enabled: Boolean(targetBriefId),
  });

  const campaign = campaignQuery.data?.campaign;
  const brief = briefQuery.data?.brief;

  const handleExtractRequirements = async () => {
    if (!brief || isStartingExtraction) return;
    setExtractError(null);
    setIsStartingExtraction(true);
    try {
      await apiClient.enqueueBriefExtraction(brief.id, createIdempotencyKey());
      navigate(`/campaigns/${campaignId}/briefs/${brief.id}/requirements`);
    } catch (err) {
      setExtractError(
        err instanceof Error ? err.message : 'Could not queue requirements extraction.',
      );
    } finally {
      setIsStartingExtraction(false);
    }
  };

  return (
    <div className="w-full space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Link
          to="/"
          className="inline-flex items-center gap-1.5 min-h-[44px] text-[14px] font-medium text-secondary hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-lg px-2 -ml-2"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          All campaigns
        </Link>
        {campaign ? <DeleteCampaign campaign={campaign} detail /> : null}
      </div>

      <StepProgress
        current="Brief"
        campaignId={campaignId}
        briefId={brief?.id}
        canAccessRequirements={Boolean(brief)}
        isRequirementsConfirmed={brief?.status === 'confirmed'}
      />

      {campaignQuery.isLoading ? (
        <div className="studio-surface rounded-[14px] p-8 text-center text-[14px] text-secondary">
          Loading campaign…
        </div>
      ) : null}

      {campaignQuery.error ? (
        <Alert
          tone="error"
          title="Could not open campaign"
          actions={
            <Button variant="secondary" onClick={() => void campaignQuery.refetch()}>
              Retry
            </Button>
          }
        >
          <p>
            {campaignQuery.error instanceof Error
              ? campaignQuery.error.message
              : 'This campaign could not be found in your workspace.'}
          </p>
        </Alert>
      ) : null}

      {campaign ? (
        <>
          <header className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2.5">
                <h1 className="text-[24px] sm:text-[28px] font-semibold tracking-[-0.02em] text-ink">
                  {campaign.title}
                </h1>
                {campaign.brandName ? (
                  <span className="rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5 text-[12px] font-medium text-secondary">
                    {campaign.brandName}
                  </span>
                ) : null}
              </div>
              <p className="text-[14px] text-secondary">
                {brief?.status === 'confirmed'
                  ? 'Brief revision and requirements checklist are confirmed.'
                  : 'Extract testable requirements from this brief before video review.'}
              </p>
            </div>

            {brief && !showNewRevisionForm ? (
              <div className="flex flex-wrap items-center gap-2">
                {brief.status === 'confirmed' ? (
                  <>
                    <Link
                      to={`/campaigns/${campaign.id}/briefs/${brief.id}/video`}
                      className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-[var(--accent)] text-[var(--accent-foreground)] hover:bg-[var(--accent-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg-canvas)]"
                    >
                      Upload creator video
                      <ArrowRight className="h-4 w-4" aria-hidden="true" />
                    </Link>
                    <Link
                      to={`/campaigns/${campaign.id}/briefs/${brief.id}/requirements`}
                      className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:bg-[var(--bg-subtle)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      View confirmed requirements
                    </Link>
                  </>
                ) : brief.requirementsRevision > 0 ? (
                  <Link
                    to={`/campaigns/${campaign.id}/briefs/${brief.id}/requirements`}
                    className="inline-flex items-center justify-center gap-2 min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-accent text-[var(--accent-foreground)] hover:bg-accent-hover transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                  >
                    Review requirements
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </Link>
                ) : (
                  <>
                    <Button
                      variant="primary"
                      onClick={() => void handleExtractRequirements()}
                      disabled={isStartingExtraction}
                    >
                      <Sparkles className="h-4 w-4" aria-hidden="true" />
                      {isStartingExtraction ? 'Starting extraction…' : 'Extract requirements'}
                    </Button>
                    <Link
                      to={`/campaigns/${campaign.id}/briefs/${brief.id}/requirements`}
                      className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-[10px] text-[14px] font-medium bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:bg-[var(--bg-subtle)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                    >
                      Enter manually
                    </Link>
                  </>
                )}
                {brief.status !== 'confirmed' ? (
                  <Button variant="secondary" onClick={() => setShowNewRevisionForm(true)}>
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    New brief revision
                  </Button>
                ) : null}
              </div>
            ) : null}
          </header>

          {extractError ? (
            <Alert tone="error" title="Could not start extraction">
              <p>{extractError}</p>
            </Alert>
          ) : null}

          {briefQuery.isLoading ? (
            <div className="studio-surface rounded-[14px] p-8 text-center text-[14px] text-secondary">
              Loading saved brief…
            </div>
          ) : null}

          {briefQuery.error ? (
            <Alert tone="error" title="Could not load brief">
              <p>
                {briefQuery.error instanceof Error
                  ? briefQuery.error.message
                  : 'Brief could not be retrieved.'}
              </p>
            </Alert>
          ) : null}

          {showNewRevisionForm || (!targetBriefId && !briefQuery.isLoading) ? (
            <div className="space-y-3">
              {brief ? (
                <div className="flex items-center justify-between">
                  <h2 className="text-[16px] font-semibold text-ink">
                    Upload or paste a revised brief
                  </h2>
                  <Button variant="ghost" onClick={() => setShowNewRevisionForm(false)}>
                    Cancel
                  </Button>
                </div>
              ) : null}
              <BriefIntakeForm
                existingCampaign={campaign}
                onSaved={({ brief: savedBrief }) => {
                  setShowNewRevisionForm(false);
                  void queryClient.invalidateQueries({ queryKey: ['campaign', campaign.id] });
                  void queryClient.invalidateQueries({ queryKey: ['brief', savedBrief.id] });
                  void queryClient.invalidateQueries({ queryKey: ['campaigns'] });
                  navigate(`/campaigns/${campaign.id}/briefs/${savedBrief.id}`);
                }}
              />
            </div>
          ) : null}

          {brief ? <BriefViewer brief={brief} /> : null}
        </>
      ) : null}
    </div>
  );
}
