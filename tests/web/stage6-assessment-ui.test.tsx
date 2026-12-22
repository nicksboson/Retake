import type {
  AnalysisRunDto,
  FindingDto,
  FindingsSummary,
  GetRunFindingsResponse,
  RunEvidenceResponse,
  VideoVersionDto,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RunResultsPage } from '@/features/review/RunResultsPage';
import { apiClient } from '@/lib/api-client';

function makeVideo(): VideoVersionDto {
  return {
    id: 'vid_s6',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s6',
    version: 1,
    originalFilename: 'minto-stage6.mp4',
    mimeType: 'video/mp4',
    declaredSizeBytes: 2_000_000,
    actualSizeBytes: 2_000_000,
    sha256: null,
    processingState: 'ready',
    failureCode: null,
    failureMessage: null,
    metadata: {
      containerFormat: 'mov,mp4,m4a,3gp,3g2,mj2',
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
      durationMs: 45_000,
      codedWidth: 1080,
      codedHeight: 1920,
      displayWidth: 1080,
      displayHeight: 1920,
      rotation: 0,
      orientation: 'portrait',
      fps: 30,
      bitrateBps: 1_500_000,
      audioSampleRateHz: 48_000,
      audioChannels: 2,
    },
    uploadExpiresAt: '2026-12-20T01:00:00.000Z',
    validatedAt: '2026-12-20T00:00:00.000Z',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
  };
}

function makeRun(overrides: Partial<AnalysisRunDto> = {}): AnalysisRunDto {
  return {
    id: 'run_s6',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s6',
    videoId: 'vid_s6',
    videoVersion: 1,
    briefId: 'brf_s6',
    briefRevision: 1,
    confirmedRequirementCount: 3,
    inputHash: 'hash_s6',
    state: 'ready',
    stepStates: {
      mediaValidation: 'succeeded',
      videoUnderstanding: 'succeeded',
      audioTranscription: 'succeeded',
      assessment: 'succeeded',
    },
    audioOutcome: 'transcribed',
    audioLanguage: 'English',
    videoSummary: 'Minto bottle appears twice and duration hits 45,000 ms.',
    coverageLimitations: [],
    undetectedCues: [],
    incompleteEvidenceWarnings: [],
    proceedWithPartialEvidence: false,
    uncertainChecksFlagged: false,
    modelIds: {
      videoUnderstanding: 'gemini-helium',
      audioTranscription: 'whisper-large-v3',
      assessment: 'openai/gpt-oss-120b',
    },
    promptVersions: {
      videoUnderstanding: 'video_obs_v1',
      audioTranscription: 'whisper_v1',
      assessment: 'req_assess_v1',
    },
    attempts: 0,
    failureCode: null,
    failureMessage: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeFinding(overrides: Partial<FindingDto>): FindingDto {
  return {
    id: 'fnd_1',
    workspaceId: 'ws_01',
    runId: 'run_s6',
    campaignId: 'cmp_s6',
    videoId: 'vid_s6',
    videoVersion: 1,
    briefId: 'brf_s6',
    briefRevision: 1,
    requirementId: 'rqt_1',
    requirementOrderIndex: 0,
    requirementLabel: 'Duration under 45 seconds',
    requirementRule: 'Video duration must be < 45000 ms',
    requirementCategory: 'duration',
    requirementModality: 'metadata',
    requirementPriority: 'mandatory',
    requirementVerificationMode: 'deterministic',
    evaluationMode: 'deterministic',
    verdict: 'failed',
    effectiveVerdict: 'failed',
    confidence: 'high',
    rationale: 'Measured duration 45,000 ms fails strict < 45,000 ms limit.',
    suggestedFix: 'Trim 1 second from closing card.',
    suggestedInsertMs: null,
    evidenceRefs: [],
    occurrenceCount: 0,
    uncertaintyReasons: [],
    conflictNotice: null,
    modelId: 'deterministic/ffprobe-evaluator',
    promptVersion: 'deterministic_v1',
    override: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function renderReview() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/campaigns/cmp_s6/videos/vid_s6/review?runId=run_s6']}>
        <Routes>
          <Route path="/campaigns/:id/videos/:videoId/review" element={<RunResultsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Stage 6 Assessment UI: findings, multiple evidence jump links, overrides & zero-applicable state', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({
      campaign: {
        id: 'cmp_s6',
        workspaceId: 'ws_01',
        ownerId: 'usr_01',
        title: 'Minto Stage 6',
        brandName: 'Minto',
        creatorName: null,
        creatorEmail: null,
        currentBriefId: 'brf_s6',
        currentBrief: null,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      },
    });
    jest.spyOn(apiClient, 'listCampaignVideos').mockResolvedValue({ items: [makeVideo()] });
    jest.spyOn(apiClient, 'listCampaignRuns').mockResolvedValue({ items: [makeRun()] });
    jest.spyOn(apiClient, 'getVideoPlaybackUrl').mockResolvedValue({
      videoId: 'vid_s6',
      durationMs: 45_000,
      playbackUrl: 'https://storage.local/signed/minto-stage6.mp4',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    jest.spyOn(apiClient, 'getRunEvidence').mockResolvedValue({
      run: makeRun(),
      summary: {
        videoId: 'vid_s6',
        videoVersion: 1,
        originalFilename: 'minto-stage6.mp4',
        durationMs: 45_000,
        orientation: 'portrait',
        audioOutcome: 'transcribed',
        audioLanguage: 'English',
        videoSummary: 'Minto bottle appears twice.',
        coverageLimitations: [],
        undetectedCues: [],
        incompleteEvidenceWarnings: [],
        observationCount: 2,
        transcriptCount: 1,
        conflictCount: 0,
        unresolvedConflictCount: 0,
      },
      observations: [],
      transcriptSegments: [],
      conflicts: [],
      nextCursor: null,
    } satisfies RunEvidenceResponse);
  });

  it('displays server summary, multiple evidence timestamps wired to video seek, separate suggested fixes, and verdict override flow', async () => {
    const user = userEvent.setup();
    const findingFail = makeFinding({
      id: 'fnd_dur',
      conflictNotice: 'Deterministic check failed at 45,000 ms contradicting model summary.',
    });
    const findingMulti = makeFinding({
      id: 'fnd_multi',
      requirementId: 'rqt_2',
      requirementOrderIndex: 1,
      requirementLabel: 'Show Minto bottle twice',
      requirementRule: 'Display bottle early and near outro',
      requirementCategory: 'visual',
      requirementModality: 'visual',
      requirementVerificationMode: 'semantic',
      evaluationMode: 'semantic',
      verdict: 'satisfied',
      effectiveVerdict: 'satisfied',
      rationale: 'Bottle appears at 1.2s and 18.5s.',
      suggestedFix: null,
      occurrenceCount: 2,
      evidenceRefs: [
        {
          evidenceId: 'ev_v_1',
          source: 'gemini_visual',
          startMs: 1200,
          endMs: 3000,
          quote: 'Bottle held in opening frame',
        },
        {
          evidenceId: 'ev_v_2',
          source: 'gemini_visual',
          startMs: 18_500,
          endMs: 21_000,
          quote: 'Bottle closeup near end card',
        },
      ],
    });
    const findingSubj = makeFinding({
      id: 'fnd_subj',
      requirementId: 'rqt_3',
      requirementOrderIndex: 2,
      requirementLabel: 'Authentic tone',
      requirementRule: 'Keep delivery natural',
      requirementCategory: 'subjective_direction',
      requirementModality: 'subjective',
      requirementPriority: 'recommended',
      requirementVerificationMode: 'semantic',
      evaluationMode: 'semantic',
      verdict: 'uncertain',
      effectiveVerdict: 'uncertain',
      rationale: 'Subjective tone requires human review.',
      uncertaintyReasons: ['Subjective creative direction requires human judgment'],
    });

    const summaryBefore: FindingsSummary = {
      totalRequirements: 3,
      applicableCount: 3,
      satisfiedCount: 1,
      failedCount: 1,
      uncertainCount: 1,
      notApplicableCount: 0,
      mandatoryUnresolvedCount: 1,
      mandatoryFailedCount: 1,
      mandatoryUncertainCount: 0,
      overriddenCount: 0,
      scorePercentage: 33,
      hasIncompleteEvidence: false,
      unresolvedSpeechConflicts: 0,
      allMandatorySatisfied: false,
      requiresHumanReview: true,
    };

    let responseData: GetRunFindingsResponse = {
      run: makeRun(),
      summary: summaryBefore,
      findings: [findingFail, findingMulti, findingSubj],
    };

    jest.spyOn(apiClient, 'getRunFindings').mockImplementation(async () => responseData);

    const overrideSpy = jest
      .spyOn(apiClient, 'overrideFinding')
      .mockImplementation(async (findingId, payload) => {
        const updatedFinding = makeFinding({
          id: findingId,
          verdict: 'failed',
          effectiveVerdict: payload.verdict,
          override: {
            verdict: payload.verdict,
            reason: payload.reason,
            overriddenBy: 'usr_01',
            overriddenAt: '2026-12-20T01:00:00.000Z',
          },
        });
        const nextSummary: FindingsSummary = {
          ...summaryBefore,
          satisfiedCount: 2,
          failedCount: 0,
          mandatoryUnresolvedCount: 0,
          mandatoryFailedCount: 0,
          overriddenCount: 1,
          scorePercentage: 67,
          allMandatorySatisfied: true,
          requiresHumanReview: true,
        };
        responseData = {
          run: makeRun(),
          summary: nextSummary,
          findings: [updatedFinding, findingMulti, findingSubj],
        };
        return { finding: updatedFinding, summary: nextSummary };
      });

    renderReview();

    const assessmentTab = await screen.findByRole('tab', { name: /^Assessment$/i });
    await user.click(assessmentTab);
    const modal = await screen.findByRole('dialog', { name: 'Assessment' });

    expect(await within(modal).findByText('33%')).toBeInTheDocument();
    expect(within(modal).getByText('67%')).toBeInTheDocument();
    expect(within(modal).getByText(/Resolve the remaining mandatory/)).toBeInTheDocument();
    expect(within(modal).getAllByText('How to improve').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button',{name:'Overview'})).not.toBeInTheDocument();
    // Video seek via multiple evidence occurrences on finding #2 (closes modal to inspect video)
    const videoEl = (await screen.findByLabelText(/Creator cut version 1: minto-stage6\.mp4/i)) as HTMLVideoElement;
    await user.click(within(modal).getByRole('button', { name: /Jump to 00:18\.500/i }));
    expect(videoEl.currentTime).toBe(18.5);
    expect(screen.queryByRole('dialog', { name: 'Assessment' })).not.toBeInTheDocument();

    // Check secondary views menu
    const more=screen.getByRole('button',{name:'More review views'});
    await user.click(more);
    for (const name of ['Overview','Visuals','Speech',/Conflicts/])
      expect(screen.getByRole('button',{name})).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(more).toHaveAttribute('aria-expanded','false');

    // Reopen Assessment modal and override duration finding from Failed -> Satisfied
    await user.click(screen.getByRole('tab', { name: /^Assessment$/i }));
    const durCard = screen.getByText('Duration under 45 seconds').closest('article')!;
    await user.click(within(durCard).getByRole('button', { name: /Override verdict/i }));
    await user.selectOptions(within(durCard).getByLabelText(/Reviewer verdict/i), 'satisfied');
    await user.type(
      within(durCard).getByLabelText(/Override reason/i),
      'Exact 45.0s cut approved by account lead'
    );
    await user.click(within(durCard).getByRole('button', { name: /Save override/i }));

    await waitFor(() => {
      expect(overrideSpy).toHaveBeenCalledWith(
        'fnd_dur',
        { verdict: 'satisfied', reason: 'Exact 45.0s cut approved by account lead' },
        expect.any(String)
      );
    });

    expect(await within(durCard).findByText(/Overridden from Needs changes/i)).toBeInTheDocument();

    // Modal closes via icon X button
    await user.click(within(screen.getByRole('dialog', { name: 'Assessment' })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog', { name: 'Assessment' })).not.toBeInTheDocument();
  });

  it('renders N/A score cleanly when zero applicable requirements exist', async () => {
    const user = userEvent.setup();
    jest.spyOn(apiClient, 'getRunFindings').mockResolvedValue({
      run: makeRun(),
      summary: {
        totalRequirements: 1,
        applicableCount: 0,
        satisfiedCount: 0,
        failedCount: 0,
        uncertainCount: 0,
        notApplicableCount: 1,
        mandatoryUnresolvedCount: 0,
        mandatoryFailedCount: 0,
        mandatoryUncertainCount: 0,
        overriddenCount: 0,
        scorePercentage: null,
        hasIncompleteEvidence: false,
        unresolvedSpeechConflicts: 0,
        allMandatorySatisfied: true,
        requiresHumanReview: false,
      },
      findings: [
        makeFinding({
          verdict: 'not_applicable',
          effectiveVerdict: 'not_applicable',
          rationale: 'Unboxing rule does not apply to digital app demo.',
        }),
      ],
    });

    renderReview();
    await user.click(await screen.findByRole('tab', { name: /^Assessment$/i }));
    expect(await screen.findByText(/No requirements apply/i)).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
  });
});
