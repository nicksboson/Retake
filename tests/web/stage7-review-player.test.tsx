import type {
  AnalysisRunDto,
  FindingDto,
  RunEvidenceResponse,
  VideoVersionDto,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { RunResultsPage } from '@/features/review/RunResultsPage';
import { apiClient } from '@/lib/api-client';

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-search">{loc.search}</div>;
}

function makeVideo(): VideoVersionDto {
  return {
    id: 'vid_s7',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s7',
    version: 1,
    originalFilename: 'minto-stage7.mp4',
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
      durationMs: 30_000,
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

function makeRun(): AnalysisRunDto {
  return {
    id: 'run_s7',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s7',
    videoId: 'vid_s7',
    videoVersion: 1,
    briefId: 'brf_s7',
    briefRevision: 1,
    confirmedRequirementCount: 3,
    inputHash: 'hash_s7',
    state: 'ready',
    stepStates: {
      mediaValidation: 'succeeded',
      videoUnderstanding: 'succeeded',
      audioTranscription: 'succeeded',
      assessment: 'succeeded',
    },
    audioOutcome: 'transcribed',
    audioLanguage: 'English',
    videoSummary: 'Bottle shown at 0s and 25s.',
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
  };
}

function makeFinding(overrides: Partial<FindingDto>): FindingDto {
  return {
    id: 'fnd_1',
    workspaceId: 'ws_01',
    runId: 'run_s7',
    campaignId: 'cmp_s7',
    videoId: 'vid_s7',
    videoVersion: 1,
    briefId: 'brf_s7',
    briefRevision: 1,
    requirementId: 'rqt_1',
    requirementOrderIndex: 0,
    requirementLabel: 'Bottle shown',
    requirementRule: 'Show bottle clearly',
    requirementCategory: 'visual',
    requirementModality: 'visual',
    requirementPriority: 'mandatory',
    requirementVerificationMode: 'semantic',
    evaluationMode: 'semantic',
    verdict: 'satisfied',
    effectiveVerdict: 'satisfied',
    confidence: 'high',
    rationale: 'Bottle visible.',
    suggestedFix: null,
    suggestedInsertMs: null,
    evidenceRefs: [],
    occurrenceCount: 0,
    uncertaintyReasons: [],
    conflictNotice: null,
    modelId: 'openai/gpt-oss-120b',
    promptVersion: 'req_assess_v1',
    override: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

describe('Stage 7 Review Player UI: timeline markers, keyboard seek, Whole video grouping, URL restoration & no extra model calls', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({
      campaign: {
        id: 'cmp_s7',
        workspaceId: 'ws_01',
        ownerId: 'usr_01',
        title: 'Minto Stage 7',
        brandName: 'Minto',
        creatorName: null,
        creatorEmail: null,
        currentBriefId: 'brf_s7',
        currentBrief: null,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      },
    });
    jest.spyOn(apiClient, 'listCampaignVideos').mockResolvedValue({ items: [makeVideo()] });
    jest.spyOn(apiClient, 'listCampaignRuns').mockResolvedValue({ items: [makeRun()] });
    jest.spyOn(apiClient, 'getVideoPlaybackUrl').mockResolvedValue({
      videoId: 'vid_s7',
      durationMs: 30_000,
      playbackUrl: 'https://storage.local/signed/minto-stage7.mp4?token=secret_tok',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
    jest.spyOn(apiClient, 'getRunEvidence').mockResolvedValue({
      run: makeRun(),
      summary: {
        videoId: 'vid_s7',
        videoVersion: 1,
        originalFilename: 'minto-stage7.mp4',
        durationMs: 30_000,
        orientation: 'portrait',
        audioOutcome: 'transcribed',
        audioLanguage: 'English',
        videoSummary: 'Bottle shown at 0s and 25s.',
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
    jest.spyOn(apiClient, 'getRunFindings').mockResolvedValue({
      run: makeRun(),
      summary: {
        totalRequirements: 3,
        applicableCount: 3,
        satisfiedCount: 1,
        failedCount: 1,
        uncertainCount: 1,
        notApplicableCount: 0,
        mandatoryUnresolvedCount: 2,
        mandatoryFailedCount: 1,
        mandatoryUncertainCount: 1,
        overriddenCount: 0,
        scorePercentage: 33,
        hasIncompleteEvidence: false,
        unresolvedSpeechConflicts: 0,
        allMandatorySatisfied: false,
        requiresHumanReview: true,
      },
      findings: [
        makeFinding({
          id: 'fnd_pass',
          requirementLabel: 'Bottle opening shot',
          verdict: 'satisfied',
          effectiveVerdict: 'satisfied',
          evidenceRefs: [
            {
              evidenceId: 'ev_1',
              source: 'gemini_visual',
              startMs: 0,
              endMs: 2000,
              quote: 'Bottle shown at 0s',
            },
          ],
        }),
        makeFinding({
          id: 'fnd_fail',
          requirementId: 'rqt_2',
          requirementOrderIndex: 1,
          requirementLabel: 'Missing legal disclaimer',
          verdict: 'failed',
          effectiveVerdict: 'failed',
          evidenceRefs: [
            {
              evidenceId: 'ev_2',
              source: 'gemini_ocr',
              startMs: 500,
              endMs: 2500,
              quote: 'Disclaimer text illegible',
            },
          ],
        }),
        makeFinding({
          id: 'fnd_manual',
          requirementId: 'rqt_3',
          requirementOrderIndex: 2,
          requirementLabel: 'Include #ad in caption',
          evaluationMode: 'manual_off_video',
          verdict: 'uncertain',
          effectiveVerdict: 'uncertain',
          evidenceRefs: [],
        }),
      ],
    });
  });

  it('restores tab/filter/selection from URL without storing signed URLs, groups untimed under Whole video, supports keyboard seek & crowded marker picker, and never triggers extra model calls', async () => {
    const user = userEvent.setup();
    const triggerSpy = jest.spyOn(apiClient, 'triggerRunAssessment');

    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter
          initialEntries={[
            '/campaigns/cmp_s7/videos/vid_s7/review?runId=run_s7&tab=assessment&filter=all&finding=fnd_fail',
          ]}
        >
          <Routes>
            <Route
              path="/campaigns/:id/videos/:videoId/review"
              element={
                <>
                  <RunResultsPage />
                  <LocationProbe />
                </>
              }
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    );

    // Open Assessment modal and inspect restored selected finding + Whole video section
    await user.click(await screen.findByRole('tab', { name: /^Assessment$/i }));
    const wholeVideoSection = await screen.findByRole('region', { name: /Whole video/i });
    expect(within(wholeVideoSection).getByText('Include #ad in caption')).toBeInTheDocument();

    const failCard = screen.getByText('Missing legal disclaimer').closest('article')!;
    expect(failCard).toHaveAttribute('data-selected', 'true');

    // Never leaks signed playback URL/token into browser URL
    expect(screen.getByTestId('location-search').textContent).not.toContain('secret_tok');

    // Close Assessment modal to interact with full-width video theater
    await user.click(within(screen.getByRole('dialog', { name: 'Assessment' })).getByRole('button', { name: 'Close' }));

    // Keyboard seek on timeline scrubber (ArrowRight +2s, Home -> 0s, End -> 30s)
    const videoEl = (await screen.findByLabelText(/Creator cut version 1: minto-stage7\.mp4/i)) as HTMLVideoElement;
    const slider = screen.getByRole('slider', { name: /Seek video timeline/i });
    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(videoEl.currentTime).toBe(2);
    fireEvent.keyDown(slider, { key: 'Home' });
    expect(videoEl.currentTime).toBe(0);
    fireEvent.keyDown(slider, { key: 'End' });
    expect(videoEl.currentTime).toBe(30);

    // Crowded marker group button (0ms + 500ms -> 2 markers) opens picker popover
    const groupBtn = screen.getByRole('button', { name: /2 findings near 00:00\.000/i });
    await user.click(groupBtn);
    const picker = await screen.findByRole('region', { name: /Findings grouped near/i });
    await user.click(within(picker).getByRole('button', { name: /Bottle opening shot/i }));
    expect(videoEl.currentTime).toBe(0);

    // Reopen Assessment modal for filter & email selection checks
    await user.click(screen.getByRole('tab', { name: /^Assessment$/i }));
    const modal = screen.getByRole('dialog', { name: 'Assessment' });

    await user.click(within(modal).getByRole('button',{name:'Needs attention'}));
    await user.click(within(modal).getByRole('checkbox',{name:/Select all needing attention/}));
    expect(within(modal).getAllByRole('checkbox',{name:/Include in email:/})).toHaveLength(2);
    expect(within(modal).getByRole('button',{name:'Draft email (2)'})).toBeEnabled();
    await user.click(within(modal).getByRole('checkbox',{name:/Include in email: Missing legal disclaimer/}));
    expect(within(modal).getByRole('button',{name:'Draft email (1)'})).toBeEnabled();
    // Filters: Needs attention, Passed, Manual, All
    await user.click(within(modal).getByRole('button', { name: /^Passed$/i }));
    expect(within(modal).getByText('Bottle opening shot')).toBeInTheDocument();
    await user.click(within(modal).getByRole('checkbox',{name:/Select all shown/}));
    expect(within(modal).getByRole('button',{name:'Draft email (1)'})).toBeEnabled();
    await user.click(within(modal).getByRole('checkbox',{name:/Select all shown/}));
    expect(within(modal).getByRole('button',{name:'Draft email (1)'})).toBeEnabled();
    expect(within(modal).queryByText('Missing legal disclaimer')).not.toBeInTheDocument();

    await user.click(within(modal).getByRole('button', { name: /^Manual review$/i }));
    expect(within(modal).getByText('Include #ad in caption')).toBeInTheDocument();
    expect(within(modal).queryByText('Bottle opening shot')).not.toBeInTheDocument();

    await user.click(within(modal).getByRole('button', { name: 'Close' }));

    // Zero extra AI model calls on tab/filter/marker navigation
    expect(triggerSpy).not.toHaveBeenCalled();

    // Native fallback toggle enables native controls attribute cleanly
    await user.click(screen.getByRole('button', { name: /Native controls/i }));
    expect(videoEl).toHaveAttribute('controls');

    // Add note button on playback bar pauses player and opens note editor modal
    Object.defineProperty(crypto, 'randomUUID', {
      value: () => '0c998da5-6a33-4ebf-899b-8bb5abf90510',
      configurable: true,
    });
    videoEl.pause = jest.fn();
    await user.click(screen.getByRole('button', { name: /Add note/i }));
    expect(videoEl.pause).toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Note editor' })).toBeInTheDocument();
  });
});
