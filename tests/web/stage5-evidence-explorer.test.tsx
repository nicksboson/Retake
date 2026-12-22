import type {
  AnalysisRunDto,
  RunEvidenceResponse,
  SpeechConflictDto,
  VideoVersionDto,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { RunResultsPage } from '@/features/review/RunResultsPage';
import { AnalysisRunStatusCard } from '@/features/videos/AnalysisRunStatusCard';
import { apiClient } from '@/lib/api-client';

function makeVideo(overrides: Partial<VideoVersionDto> = {}): VideoVersionDto {
  return {
    id: 'vid_s5',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s5',
    version: 1,
    originalFilename: 'minto-cut-v1.mp4',
    mimeType: 'video/mp4',
    declaredSizeBytes: 1_500_000,
    actualSizeBytes: 1_500_000,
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
      bitrateBps: 1_200_000,
      audioSampleRateHz: 48_000,
      audioChannels: 2,
    },
    uploadExpiresAt: '2026-12-20T01:00:00.000Z',
    validatedAt: '2026-12-20T00:00:00.000Z',
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeRun(overrides: Partial<AnalysisRunDto> = {}): AnalysisRunDto {
  return {
    id: 'run_s5',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s5',
    videoId: 'vid_s5',
    videoVersion: 1,
    briefId: 'brf_s5',
    briefRevision: 1,
    confirmedRequirementCount: 4,
    inputHash: 'hash_s5',
    state: 'ready',
    stepStates: {
      mediaValidation: 'succeeded',
      videoUnderstanding: 'succeeded',
      audioTranscription: 'succeeded',
      assessment: 'pending',
    },
    audioOutcome: 'transcribed',
    audioLanguage: 'English',
    videoSummary: 'Creator shows Minto bottle at 0s and mentions promo code near 14.5s.',
    coverageLimitations: ['Small watermark cropped near bottom right'],
    undetectedCues: [],
    incompleteEvidenceWarnings: [
      'Dropped 1 model observation with invalid or out-of-bounds timestamps after re-verification; review timing coverage manually.',
    ],
    proceedWithPartialEvidence: false,
    uncertainChecksFlagged: false,
    modelIds: {
      videoUnderstanding: 'gemini-helium',
      audioTranscription: 'whisper-large-v3',
      assessment: null,
    },
    promptVersions: {
      videoUnderstanding: 'video_obs_v1',
      audioTranscription: 'whisper_v1',
      assessment: null,
    },
    attempts: 0,
    failureCode: null,
    failureMessage: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeConflict(overrides: Partial<SpeechConflictDto> = {}): SpeechConflictDto {
  return {
    id: 'cnf_s5_1',
    workspaceId: 'ws_01',
    runId: 'run_s5',
    startMs: 14_500,
    endMs: 16_000,
    kind: 'code_or_number_mismatch',
    geminiObservationId: 'obs_aud_1',
    geminiEvidenceId: 'obs_03',
    geminiText: 'Use promo SAVE10',
    whisperSegmentIds: ['seg_1'],
    whisperEvidenceIds: ['seg_01'],
    whisperText: 'Use promo SAVE20 today',
    status: 'unresolved',
    resolutionChoice: null,
    resolvedText: null,
    resolutionNote: null,
    resolvedAt: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function makeEvidenceResponse(overrides: Partial<RunEvidenceResponse> = {}): RunEvidenceResponse {
  const run = overrides.run ?? makeRun();
  const conflict = makeConflict();
  return {
    run,
    summary: {
      videoId: 'vid_s5',
      videoVersion: 1,
      originalFilename: 'minto-cut-v1.mp4',
      durationMs: 30_000,
      orientation: 'portrait',
      audioOutcome: run.audioOutcome ?? 'transcribed',
      audioLanguage: run.audioLanguage ?? 'English',
      videoSummary: run.videoSummary ?? null,
      coverageLimitations: run.coverageLimitations ?? [],
      undetectedCues: run.undetectedCues ?? [],
      incompleteEvidenceWarnings: run.incompleteEvidenceWarnings ?? [],
      observationCount: 3,
      transcriptCount: 1,
      conflictCount: 1,
      unresolvedConflictCount: 1,
    },
    observations: [
      {
        id: 'obs_vis_1',
        workspaceId: 'ws_01',
        runId: 'run_s5',
        evidenceId: 'obs_01',
        source: 'gemini_visual',
        modality: 'visual',
        startMs: 0,
        endMs: 2500,
        content: 'Minto bottle visible right at opening frame',
        verbatimText: null,
        uncertainty: null,
        rawStartSec: 0,
        rawEndSec: 2.5,
        modelId: 'gemini-helium',
        promptVersion: 'video_obs_v1',
        createdAt: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'obs_ocr_1',
        workspaceId: 'ws_01',
        runId: 'run_s5',
        evidenceId: 'obs_02',
        source: 'gemini_ocr',
        modality: 'ocr',
        startMs: 14_000,
        endMs: 17_000,
        content: 'On-screen text overlay reads SAVE20',
        verbatimText: 'SAVE20',
        uncertainty: null,
        rawStartSec: 14,
        rawEndSec: 17,
        modelId: 'gemini-helium',
        promptVersion: 'video_obs_v1',
        createdAt: '2026-12-20T00:00:00.000Z',
      },
      {
        id: 'obs_aud_1',
        workspaceId: 'ws_01',
        runId: 'run_s5',
        evidenceId: 'obs_03',
        source: 'gemini_audio',
        modality: 'audio',
        startMs: 14_500,
        endMs: 15_600,
        content: 'Creator says SAVE10',
        verbatimText: 'Use promo SAVE10',
        uncertainty: null,
        rawStartSec: 14.5,
        rawEndSec: 15.6,
        modelId: 'gemini-helium',
        promptVersion: 'video_obs_v1',
        createdAt: '2026-12-20T00:00:00.000Z',
      },
    ],
    transcriptSegments: [
      {
        id: 'seg_1',
        workspaceId: 'ws_01',
        runId: 'run_s5',
        evidenceId: 'seg_01',
        source: 'whisper',
        startMs: 14_500,
        endMs: 16_000,
        content: 'Use promo SAVE20 today',
        language: 'English',
        uncertainty: null,
        noSpeechProb: 0.01,
        avgLogprob: -0.1,
        words: [],
        modelId: 'whisper-large-v3',
        promptVersion: 'whisper_v1',
        createdAt: '2026-12-20T00:00:00.000Z',
      },
    ],
    conflicts: [conflict],
    nextCursor: null,
    ...overrides,
  };
}

function renderResultsPage(initialPath = '/campaigns/cmp_s5/videos/vid_s5/review?runId=run_s5&tab=overview') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route
            path="/campaigns/:id/videos/:videoId/review"
            element={<RunResultsPage />}
          />
          <Route path="/campaigns/:id/runs/:runId/review" element={<RunResultsPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
}

describe('Stage 5 Evidence & Transcript Explorer UI', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({
      campaign: {
        id: 'cmp_s5',
        workspaceId: 'ws_01',
        ownerId: 'usr_01',
        title: 'Minto Spring Campaign',
        brandName: 'Minto',
        creatorName: null,
        creatorEmail: null,
        currentBriefId: 'brf_s5',
        currentBrief: null,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      },
    });
    jest.spyOn(apiClient, 'listCampaignVideos').mockResolvedValue({
      items: [makeVideo()],
    });
    jest.spyOn(apiClient, 'listCampaignRuns').mockResolvedValue({
      items: [makeRun()],
    });
    jest.spyOn(apiClient, 'getVideoPlaybackUrl').mockResolvedValue({
      videoId: 'vid_s5',
      durationMs: 30_000,
      playbackUrl: 'https://storage.local/signed/minto-cut-v1.mp4',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('automatically transitions from active Stage 4 status to Stage 5 results when polling completes with ready', async () => {
    jest.useFakeTimers();

    const readyRun = makeRun({ state: 'ready' });
    jest.spyOn(apiClient, 'getAnalysisRun').mockResolvedValue({
      run: readyRun,
      jobs: [],
      evidenceCounts: { observations: 3, transcriptSegments: 1, conflicts: 1, unresolvedConflicts: 1 },
    });

    const onReady = jest.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AnalysisRunStatusCard
          initialRun={makeRun({
            state: 'processing',
            stepStates: {
              mediaValidation: 'succeeded',
              videoUnderstanding: 'running',
              audioTranscription: 'running',
              assessment: 'pending',
            },
          })}
          onReadyAutoContinue={onReady}
        />
      </QueryClientProvider>
    );

    await act(async () => {
      jest.advanceTimersByTime(2100);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(onReady).toHaveBeenCalledWith(expect.objectContaining({ id: 'run_s5', state: 'ready' }));
    });
  });

  it('renders tabs, filters, incomplete warnings, syncs <video> currentTime on Jump (including startMs = 0), and resolves speech conflicts persistently', async () => {
    const user = userEvent.setup();
    let currentEvidence = makeEvidenceResponse();

    const getEvidenceSpy = jest
      .spyOn(apiClient, 'getRunEvidence')
      .mockImplementation(async (_runId, query) => {
        if (query?.tab === 'visuals' && query.source === 'gemini_ocr') {
          return {
            ...currentEvidence,
            observations: currentEvidence.observations.filter((o) => o.source === 'gemini_ocr'),
            transcriptSegments: [],
            conflicts: [],
          };
        }
        if (query?.tab === 'speech') {
          return {
            ...currentEvidence,
            observations: currentEvidence.observations.filter((o) => o.source === 'gemini_audio'),
          };
        }
        if (query?.tab === 'conflicts') {
          return {
            ...currentEvidence,
            observations: [],
            transcriptSegments: [],
          };
        }
        return currentEvidence;
      });

    const resolveSpy = jest
      .spyOn(apiClient, 'resolveSpeechConflict')
      .mockImplementation(async (_runId, conflictId, payload) => {
        const resolvedConflict = makeConflict({
          id: conflictId,
          status: 'resolved',
          resolutionChoice: payload.choice,
          resolvedText: 'Use promo SAVE20 today',
          resolvedAt: '2026-12-20T00:05:00.000Z',
        });
        currentEvidence = {
          ...currentEvidence,
          summary: { ...currentEvidence.summary, unresolvedConflictCount: 0 },
          conflicts: [resolvedConflict],
        };
        return { conflict: resolvedConflict, unresolvedConflictCount: 0 };
      });

    renderResultsPage();

    // Incomplete evidence warning banner and overview appear
    expect(
      await screen.findByText(/Dropped 1 model observation with invalid or out-of-bounds/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Creator shows Minto bottle at 0s and mentions promo code near 14\.5s\./i)
    ).toBeInTheDocument();

    // Video player mounted cleanly
    const videoEl = (await screen.findByLabelText(/Creator cut version 1: minto-cut-v1\.mp4/i)) as HTMLVideoElement;

    // Click Jump to 00:14.500 -> video.currentTime becomes 14.5
    const jump14Btn = screen.getAllByRole('button', { name: /Jump to 00:14\.500/i })[0]!;
    await user.click(jump14Btn);
    expect(videoEl.currentTime).toBe(14.5);

    // Click Jump to 00:00.000 -> video.currentTime becomes 0 (startMs = 0)
    const jump0Btn = screen.getByRole('button', { name: /Jump to 00:00\.000/i });
    await user.click(jump0Btn);
    expect(videoEl.currentTime).toBe(0);

    // Switch to Visuals tab and filter to Gemini OCR
    await user.click(screen.getByRole('button',{name:'More review views'}));
    await user.click(screen.getByRole('button', { name: /^Visuals$/i }));
    await user.click(screen.getByRole('button', { name: /^On-screen text$/i }));
    await waitFor(() => {
      expect(getEvidenceSpy).toHaveBeenCalledWith(
        'run_s5',
        expect.objectContaining({ tab: 'visuals', source: 'gemini_ocr' })
      );
    });
    expect(await screen.findByText(/On-screen text overlay reads SAVE20/i)).toBeInTheDocument();

    // Switch to Conflicts tab: retains both verbatim quotes and persists resolution
    await user.click(screen.getByRole('button',{name:'More review views'}));
    await user.click(screen.getByRole('button', { name: /Conflicts/i }));
    const conflictCard = (await screen.findByText('Use promo SAVE10')).closest('article')!;
    expect(within(conflictCard).getByText('Use promo SAVE20 today')).toBeInTheDocument();

    await user.click(within(conflictCard).getByRole('button', { name: /Keep Transcript/i }));
    await waitFor(() => {
      expect(resolveSpy).toHaveBeenCalledWith(
        'run_s5',
        'cnf_s5_1',
        { choice: 'keep_whisper' },
        expect.any(String)
      );
    });

    expect(await within(conflictCard).findByText(/Kept Transcript/i)).toBeInTheDocument();

    // Test custom transcript resolution path
    await user.click(within(conflictCard).getByRole('button', { name: /Custom transcript/i }));
    const customInput = within(conflictCard).getByLabelText(/Confirmed spoken phrase/i);
    await user.clear(customInput);
    await user.type(customInput, 'Use code SAVE20 right now');
    await user.click(within(conflictCard).getByRole('button', { name: /Save resolution/i }));
    await waitFor(() => {
      expect(resolveSpy).toHaveBeenCalledWith(
        'run_s5',
        'cnf_s5_1',
        expect.objectContaining({
          choice: 'custom',
          resolvedText: 'Use code SAVE20 right now',
        }),
        expect.any(String)
      );
    });
  });

  it('loads additional pages when Load more evidence is clicked', async () => {
    const user = userEvent.setup();
    jest.spyOn(apiClient, 'getRunEvidence').mockImplementation(async (_runId, query) => {
      if (query?.cursor === '1') {
        return makeEvidenceResponse({
          observations: [
            {
              id: 'obs_page_2',
              workspaceId: 'ws_01',
              runId: 'run_s5',
              evidenceId: 'obs_04',
              source: 'gemini_visual',
              modality: 'visual',
              startMs: 22_000,
              endMs: 25_000,
              content: 'Closing call-to-action card shown',
              verbatimText: 'Shop today',
              uncertainty: null,
              rawStartSec: 22,
              rawEndSec: 25,
              modelId: 'gemini-helium',
              promptVersion: 'video_obs_v1',
              createdAt: '2026-12-20T00:00:00.000Z',
            },
          ],
          transcriptSegments: [],
          conflicts: [],
          nextCursor: null,
        });
      }
      return makeEvidenceResponse({ nextCursor: '1' });
    });

    renderResultsPage();

    const loadMoreBtn = await screen.findByRole('button', { name: /Load more evidence/i });
    await user.click(loadMoreBtn);
    expect(await screen.findByText(/Closing call-to-action card shown/i)).toBeInTheDocument();
  });

  it('displays silent audio and partial-outage empty states safely', async () => {
    const user = userEvent.setup();
    const partialRun = makeRun({
      state: 'partial',
      audioOutcome: 'silent_audio',
      audioLanguage: null,
      uncertainChecksFlagged: true,
      incompleteEvidenceWarnings: [],
      stepStates: {
        mediaValidation: 'succeeded',
        videoUnderstanding: 'failed',
        audioTranscription: 'skipped',
        assessment: 'pending',
      },
    });
    jest.spyOn(apiClient, 'listCampaignRuns').mockResolvedValue({ items: [partialRun] });
    jest.spyOn(apiClient, 'getRunEvidence').mockResolvedValue(
      makeEvidenceResponse({
        run: partialRun,
        summary: {
          videoId: 'vid_s5',
          videoVersion: 1,
          originalFilename: 'minto-cut-v1.mp4',
          durationMs: 30_000,
          orientation: 'portrait',
          audioOutcome: 'silent_audio',
          audioLanguage: null,
          videoSummary: null,
          coverageLimitations: [],
          undetectedCues: [],
          incompleteEvidenceWarnings: [],
          observationCount: 0,
          transcriptCount: 0,
          conflictCount: 0,
          unresolvedConflictCount: 0,
        },
        observations: [],
        transcriptSegments: [],
        conflicts: [],
        nextCursor: null,
      })
    );

    renderResultsPage();

    expect(
      await screen.findByText(/Partial or incomplete evidence notices/i)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Video understanding failed for this run/i)
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button',{name:'More review views'}));
    await user.click(screen.getByRole('button', { name: /^Speech$/i }));
    expect(
      await screen.findByText(/Silence was detected across the audio track/i)
    ).toBeInTheDocument();
  });
});
