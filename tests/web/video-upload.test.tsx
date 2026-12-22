import type {
  AnalysisRunDto,
  AuthSessionResponse,
  BriefRequirementsResponse,
  BriefRevisionDto,
  CampaignDto,
  JobDto,
  RequirementDto,
  VideoVersionDto,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppRoutes } from '@/app/App';
import { AuthProvider } from '@/features/auth/AuthContext';
import { apiClient } from '@/lib/api-client';

const TEST_SESSION: AuthSessionResponse = {
  user: { id: 'usr_01', displayName: 'Reviewer', isDevUser: true },
  workspace: { id: 'ws_01', name: 'Workspace A', role: 'owner' },
  csrfToken: 'csrf_test',
  authMode: 'dev',
};

const CAMPAIGN: CampaignDto = {
  id: 'cmp_v3',
  workspaceId: 'ws_01',
  ownerId: 'usr_01',
  title: 'Minto Video Launch',
  brandName: 'Minto',
  creatorName: null,
  creatorEmail: null,
  currentBriefId: 'brf_v3',
  currentBrief: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

const CONFIRMED_BRIEF: BriefRevisionDto = {
  id: 'brf_v3',
  workspaceId: 'ws_01',
  campaignId: 'cmp_v3',
  revision: 1,
  sourceType: 'paste',
  originalFilename: null,
  mimeType: 'text/plain',
  fileSizeBytes: 80,
  originalText: 'Keep ad under 45 seconds.',
  text: 'Keep ad under 45 seconds.',
  isEdited: false,
  paragraphs: [{ id: 'p_1', text: 'Keep ad under 45 seconds.', pageNumber: null }],
  pageCount: null,
  originalCharacterCount: 25,
  characterCount: 25,
  sourceHash: 'hash',
  status: 'confirmed',
  requirementsRevision: 2,
  confirmedAt: '2026-12-20T00:00:00.000Z',
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

const REQ_1: RequirementDto = {
  id: 'rqt_v3',
  briefId: 'brf_v3',
  orderIndex: 0,
  label: 'Duration under 45s',
  rule: 'Keep ad under 45 seconds.',
  sourceQuote: 'Keep ad under 45 seconds.',
  sourceLocator: 'p_1',
  category: 'duration',
  modality: 'metadata',
  priority: 'mandatory',
  verificationMode: 'deterministic',
  expectedValue: 45000,
  expectedUnit: 'ms',
  operator: 'lt',
  provenance: 'ai',
  quoteVerified: true,
  verificationWarning: null,
  matchedParagraphIds: ['p_1'],
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

function renderVideoRoute() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider initialSession={TEST_SESSION}>
        <MemoryRouter initialEntries={['/campaigns/cmp_v3/briefs/brf_v3/video']}>
          <Routes>
            <Route path="*" element={<AppRoutes />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

describe('Stage 3 Video Upload & Playback UI', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('blocks upload when brief is unconfirmed and explains next action', async () => {
    const draftBriefRes: BriefRequirementsResponse = {
      brief: { ...CONFIRMED_BRIEF, status: 'draft', confirmedAt: null },
      requirements: [REQ_1],
      conflicts: [],
      openQuestions: [],
      latestJob: null,
    };

    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign: CAMPAIGN });
    jest.spyOn(apiClient, 'getBriefRequirements').mockResolvedValue(draftBriefRes);
    jest.spyOn(apiClient, 'listCampaignVideos').mockResolvedValue({ items: [] });
    jest.spyOn(apiClient, 'listCampaignRuns').mockResolvedValue({ items: [] });

    renderVideoRoute();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/confirm requirements before uploading a video/i);
    expect(screen.getByRole('button', { name: /choose mp4 file/i })).toBeDisabled();
  });

  it('uploads MP4, polls validation, renders portrait preview, renews expired playback URL keeping time, and starts one run', async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

    const confirmedRes: BriefRequirementsResponse = {
      brief: CONFIRMED_BRIEF,
      requirements: [REQ_1],
      conflicts: [],
      openQuestions: [],
      latestJob: null,
    };

    const pendingVideo: VideoVersionDto = {
      id: 'vid_01',
      workspaceId: 'ws_01',
      campaignId: 'cmp_v3',
      version: 1,
      originalFilename: 'portrait.mp4',
      mimeType: 'video/mp4',
      declaredSizeBytes: 2048,
      actualSizeBytes: null,
      sha256: null,
      processingState: 'pending_upload',
      failureCode: null,
      failureMessage: null,
      metadata: null,
      uploadExpiresAt: '2026-12-20T01:00:00.000Z',
      validatedAt: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };

    const readyVideo: VideoVersionDto = {
      ...pendingVideo,
      actualSizeBytes: 2048,
      sha256: 'a'.repeat(64),
      processingState: 'ready',
      validatedAt: '2026-12-20T00:00:03.000Z',
      metadata: {
        containerFormat: 'mp4',
        videoCodec: 'h264',
        audioCodec: null,
        hasAudio: false,
        durationMs: 12500,
        codedWidth: 1080,
        codedHeight: 1920,
        displayWidth: 1080,
        displayHeight: 1920,
        rotation: 0,
        orientation: 'portrait',
        fps: 30,
        bitrateBps: 1500000,
        audioSampleRateHz: null,
        audioChannels: null,
      },
    };

    const validationJobQueued: JobDto = {
      id: 'job_vid_01',
      workspaceId: 'ws_01',
      kind: 'validate_video',
      resourceType: 'video_version',
      resourceId: 'vid_01',
      state: 'queued',
      stepLabel: 'Verifying video format and metadata',
      attempts: 0,
      maxAttempts: 2,
      modelId: null,
      promptVersion: null,
      failureCode: null,
      failureMessage: null,
      retryable: false,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
      startedAt: null,
      completedAt: null,
    };

    const validationJobDone: JobDto = {
      ...validationJobQueued,
      state: 'succeeded',
      attempts: 1,
      stepLabel: 'Video verified and ready',
      completedAt: '2026-12-20T00:00:03.000Z',
    };

    const createdRun: AnalysisRunDto = {
      id: 'run_01',
      workspaceId: 'ws_01',
      campaignId: 'cmp_v3',
      videoId: 'vid_01',
      videoVersion: 1,
      briefId: 'brf_v3',
      briefRevision: 1,
      confirmedRequirementCount: 1,
      inputHash: 'hash_run_01',
      state: 'queued',
      stepStates: {
        mediaValidation: 'succeeded',
        videoUnderstanding: 'pending',
        audioTranscription: 'pending',
        assessment: 'pending',
      },
      attempts: 0,
      failureCode: null,
      failureMessage: null,
      createdAt: '2026-12-20T00:01:00.000Z',
      updatedAt: '2026-12-20T00:01:00.000Z',
    };

    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign: CAMPAIGN });
    jest.spyOn(apiClient, 'getBriefRequirements').mockResolvedValue(confirmedRes);
    jest
      .spyOn(apiClient, 'listCampaignVideos')
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: [{ ...pendingVideo, processingState: 'validating' }] })
      .mockResolvedValue({ items: [readyVideo] });
    jest
      .spyOn(apiClient, 'listCampaignRuns')
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValue({ items: [createdRun] });

    jest.spyOn(apiClient, 'initVideoUpload').mockResolvedValue({
      video: pendingVideo,
      upload: {
        method: 'PUT',
        url: '/api/v1/storage/upload/tok_1',
        headers: { 'Content-Type': 'video/mp4' },
        expiresAt: '2026-12-20T01:00:00.000Z',
      },
    });
    jest.spyOn(apiClient, 'uploadVideoToSignedUrl').mockResolvedValue();
    jest.spyOn(apiClient, 'completeVideoUpload').mockResolvedValue({
      video: { ...pendingVideo, processingState: 'validating' },
      job: validationJobQueued,
      statusUrl: '/api/v1/jobs/job_vid_01',
    });
    jest.spyOn(apiClient, 'getJob').mockResolvedValue({ job: validationJobDone });

    const playbackSpy = jest
      .spyOn(apiClient, 'getVideoPlaybackUrl')
      .mockResolvedValueOnce({
        videoId: 'vid_01',
        playbackUrl: '/api/v1/storage/playback/signed_1',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        durationMs: 12500,
      })
      .mockResolvedValueOnce({
        videoId: 'vid_01',
        playbackUrl: '/api/v1/storage/playback/signed_2',
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        durationMs: 12500,
      });

    const createRunSpy = jest
      .spyOn(apiClient, 'createAnalysisRun')
      .mockResolvedValue({ run: createdRun });

    renderVideoRoute();

    const fileInput = (await screen.findByLabelText(/select mp4 video file/i)) as HTMLInputElement;
    const mp4File = new File(['ftypmp42'], 'portrait.mp4', { type: 'video/mp4' });
    await user.upload(fileInput, mp4File);

    await act(async () => {
      jest.advanceTimersByTime(2000);
    });

    const videoEl = (await screen.findByLabelText(
      /creator cut version 1: portrait\.mp4/i
    )) as HTMLVideoElement;

    expect(videoEl).toHaveAttribute('src', '/api/v1/storage/playback/signed_1');
    expect(videoEl.style.aspectRatio).toBe('1080 / 1920');
    expect(screen.getByText(/1080 × 1920 \(portrait\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Silent video \(no audio\)/i)).toBeInTheDocument();

    // Simulate expired playback URL error at 4.5s and confirm position restoration on renewal
    Object.defineProperty(videoEl, 'currentTime', { value: 4.5, writable: true, configurable: true });
    Object.defineProperty(videoEl, 'duration', { value: 12.5, writable: true, configurable: true });
    fireEvent.error(videoEl);

    await waitFor(() => {
      expect(playbackSpy).toHaveBeenCalledTimes(2);
      expect(videoEl).toHaveAttribute('src', '/api/v1/storage/playback/signed_2');
    });
    fireEvent.loadedMetadata(videoEl);
    expect(videoEl.currentTime).toBe(4.5);

    // Start analysis run with double-click guard
    const startBtn = screen.getByRole('button', { name: /analyze video/i });
    await user.dblClick(startBtn);

    expect(createRunSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Analyzing video/i)).toBeInTheDocument();
  });
});
