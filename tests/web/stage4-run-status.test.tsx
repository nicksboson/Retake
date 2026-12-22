import type { AnalysisRunDto, JobDto } from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AnalysisRunStatusCard } from '@/features/videos/AnalysisRunStatusCard';
import { apiClient } from '@/lib/api-client';

function makeJob(overrides: Partial<JobDto>): JobDto {
  return {
    id: 'job_1',
    workspaceId: 'ws_01',
    kind: 'analyze_video',
    resourceType: 'analysis_run',
    resourceId: 'run_s4',
    state: 'queued',
    stepLabel: 'Queued for video understanding',
    attempts: 0,
    maxAttempts: 3,
    modelId: 'gemini-helium',
    promptVersion: 'video_obs_v1',
    failureCode: null,
    failureMessage: null,
    retryable: false,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    startedAt: null,
    completedAt: null,
    ...overrides,
  };
}

function makeRun(overrides: Partial<AnalysisRunDto> = {}): AnalysisRunDto {
  return {
    id: 'run_s4',
    workspaceId: 'ws_01',
    campaignId: 'cmp_s4',
    videoId: 'vid_s4',
    videoVersion: 1,
    briefId: 'brf_s4',
    briefRevision: 1,
    confirmedRequirementCount: 3,
    inputHash: 'hash_s4',
    state: 'processing',
    stepStates: {
      mediaValidation: 'succeeded',
      videoUnderstanding: 'running',
      audioTranscription: 'running',
      assessment: 'pending',
    },
    audioOutcome: 'pending',
    audioLanguage: null,
    videoSummary: null,
    coverageLimitations: [],
    undetectedCues: [],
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

function renderCard(initialRun: AnalysisRunDto, initialJobs?: JobDto[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AnalysisRunStatusCard initialRun={initialRun} initialJobs={initialJobs} />
    </QueryClientProvider>
  );
}

describe('Stage 4 AnalysisRun status rows, polling, partial retry & cancellation', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(document, 'visibilityState', {
      value: 'visible',
      configurable: true,
    });
    jest.useRealTimers();
  });

  it('polls independent video & speech rows at 2s (6s hidden) until terminal ready state without invented percentages', async () => {
    jest.useFakeTimers();

    const getSpy = jest
      .spyOn(apiClient, 'getAnalysisRun')
      .mockResolvedValueOnce({
        run: makeRun({
          state: 'processing',
          stepStates: {
            mediaValidation: 'succeeded',
            videoUnderstanding: 'succeeded',
            audioTranscription: 'running',
            assessment: 'pending',
          },
          videoSummary: 'Bottle shown early.',
        }),
        jobs: [
          makeJob({
            id: 'job_v',
            kind: 'analyze_video',
            state: 'succeeded',
            stepLabel: 'Captured 3 video observations',
          }),
          makeJob({
            id: 'job_a',
            kind: 'transcribe_audio',
            state: 'running',
            stepLabel: 'Extracting audio and transcribing speech with Whisper',
            modelId: 'whisper-large-v3',
          }),
        ],
        evidenceCounts: { observations: 3, transcriptSegments: 0 },
      })
      .mockResolvedValueOnce({
        run: makeRun({
          state: 'ready',
          stepStates: {
            mediaValidation: 'succeeded',
            videoUnderstanding: 'succeeded',
            audioTranscription: 'succeeded',
            assessment: 'pending',
          },
          audioOutcome: 'transcribed',
          audioLanguage: 'English',
          videoSummary: 'Bottle shown early.',
        }),
        jobs: [
          makeJob({
            id: 'job_v',
            kind: 'analyze_video',
            state: 'succeeded',
            stepLabel: 'Captured 3 video observations',
          }),
          makeJob({
            id: 'job_a',
            kind: 'transcribe_audio',
            state: 'succeeded',
            stepLabel: 'Transcribed 2 speech segments',
            modelId: 'whisper-large-v3',
          }),
        ],
        evidenceCounts: { observations: 3, transcriptSegments: 2 },
      });

    renderCard(makeRun(), [
      makeJob({ id: 'job_v', kind: 'analyze_video', state: 'running' }),
      makeJob({ id: 'job_a', kind: 'transcribe_audio', state: 'running', modelId: 'whisper-large-v3' }),
    ]);

    // Set visibilityState to hidden before first poll resolves so next poll schedules at 6000ms
    Object.defineProperty(document, 'visibilityState', {
      value: 'hidden',
      configurable: true,
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(getSpy).toHaveBeenCalledTimes(1);

    expect(screen.getByRole('status')).toHaveTextContent('Analyzing video');
    expect(document.body.textContent).not.toMatch(/gemini|whisper|groq/i);

    // At +2000ms while hidden, second poll must not have fired yet
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(getSpy).toHaveBeenCalledTimes(1);

    // At +4000ms more (total 6000ms), second poll fires and reaches terminal ready state
    await act(async () => {
      jest.advanceTimersByTime(4000);
    });
    expect(getSpy).toHaveBeenCalledTimes(2);

    expect(screen.getByText(/video analysis complete/i)).toBeInTheDocument();
    expect(screen.getByText(/3 observations · 2 transcript segments/i)).toBeInTheDocument();
    expect(screen.getByText(/Transcribed · English/i)).toBeInTheDocument();

    // Terminal state stops further polling
    await act(async () => {
      jest.advanceTimersByTime(15000);
    });
    expect(getSpy).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  });

  it('supports retrying only the failed branch and proceeding with uncertain checks on partial runs', async () => {
    const user = userEvent.setup();
    const partialRun = makeRun({
      state: 'partial',
      stepStates: {
        mediaValidation: 'succeeded',
        videoUnderstanding: 'failed',
        audioTranscription: 'succeeded',
        assessment: 'pending',
      },
      audioOutcome: 'no_audio',
      failureCode: 'PROVIDER_TIMEOUT',
      failureMessage: 'Gemini timed out.',
    });

    const retrySpy = jest.spyOn(apiClient, 'retryAnalysisRun').mockResolvedValue({
      run: makeRun({
        state: 'processing',
        attempts: 1,
        stepStates: {
          mediaValidation: 'succeeded',
          videoUnderstanding: 'pending',
          audioTranscription: 'succeeded',
          assessment: 'pending',
        },
        audioOutcome: 'no_audio',
      }),
      jobs: [
        makeJob({
          id: 'job_v_retry',
          kind: 'analyze_video',
          state: 'queued',
          stepLabel: 'Retrying video understanding',
        }),
        makeJob({
          id: 'job_a_done',
          kind: 'transcribe_audio',
          state: 'succeeded',
          stepLabel: 'No audio track in video',
        }),
      ],
      evidenceCounts: { observations: 0, transcriptSegments: 0 },
    });

    const proceedSpy = jest
      .spyOn(apiClient, 'proceedPartialAnalysisRun')
      .mockResolvedValue({
        run: {
          ...partialRun,
          state: 'ready',
          proceedWithPartialEvidence: true,
          uncertainChecksFlagged: true,
        },
        jobs: [],
        evidenceCounts: { observations: 0, transcriptSegments: 0 },
      });

    renderCard(partialRun, [
      makeJob({
        id: 'job_v_fail',
        kind: 'analyze_video',
        state: 'failed',
        failureMessage: 'Gemini timed out.',
      }),
      makeJob({
        id: 'job_a_done',
        kind: 'transcribe_audio',
        state: 'succeeded',
        stepLabel: 'No audio track in video',
      }),
    ]);

    expect(screen.getByText('No audio track')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /proceed with uncertain checks/i }));
    expect(proceedSpy).toHaveBeenCalledWith('run_s4');
    expect(
      await screen.findByText(/checks relying on the incomplete branch will be marked uncertain/i)
    ).toBeInTheDocument();

    // Re-render partial state to test retry failed step action
    renderCard(partialRun, [
      makeJob({
        id: 'job_v_fail',
        kind: 'analyze_video',
        state: 'failed',
        failureMessage: 'Gemini timed out.',
      }),
    ]);

    await user.click(screen.getByRole('button', { name: /retry failed step/i }));
    expect(retrySpy).toHaveBeenCalledWith('run_s4', expect.any(String));
  });

  it('allows cancelling an active Stage 4 analysis run', async () => {
    const user = userEvent.setup();
    const cancelSpy = jest.spyOn(apiClient, 'cancelAnalysisRun').mockResolvedValue({
      run: makeRun({
        state: 'cancelled',
        stepStates: {
          mediaValidation: 'succeeded',
          videoUnderstanding: 'cancelled',
          audioTranscription: 'cancelled',
          assessment: 'pending',
        },
        audioOutcome: 'cancelled',
      }),
      jobs: [],
      evidenceCounts: { observations: 0, transcriptSegments: 0 },
    });

    renderCard(makeRun(), [
      makeJob({ id: 'job_v', kind: 'analyze_video', state: 'running' }),
      makeJob({ id: 'job_a', kind: 'transcribe_audio', state: 'running' }),
    ]);

    await user.click(screen.getByRole('button', { name: /cancel run/i }));
    expect(cancelSpy).toHaveBeenCalledWith('run_s4');
    expect(await screen.findByText(/analysis run created \(cancelled\)/i)).toBeInTheDocument();
  });
});
