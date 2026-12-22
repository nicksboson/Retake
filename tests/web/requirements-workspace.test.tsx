import type {
  AuthSessionResponse,
  BriefRequirementsResponse,
  BriefRevisionDto,
  CampaignDto,
  JobDto,
  RequirementDto,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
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
  id: 'cmp_minto_02',
  workspaceId: 'ws_01',
  ownerId: 'usr_01',
  title: 'Minto Launch',
  brandName: 'Minto',
  creatorName: null,
  creatorEmail: null,
  currentBriefId: 'brf_minto_02',
  currentBrief: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

const DRAFT_BRIEF: BriefRevisionDto = {
  id: 'brf_minto_02',
  workspaceId: 'ws_01',
  campaignId: 'cmp_minto_02',
  revision: 1,
  sourceType: 'paste',
  originalFilename: null,
  mimeType: 'text/plain',
  fileSizeBytes: 150,
  originalText: 'Show the Minto bottle in the first three seconds.\n\nKeep the ad under 45 seconds.',
  text: 'Show the Minto bottle in the first three seconds.\n\nKeep the ad under 45 seconds.',
  isEdited: false,
  paragraphs: [
    {
      id: 'p_1',
      text: 'Show the Minto bottle in the first three seconds.',
      pageNumber: null,
    },
    {
      id: 'p_2',
      text: 'Keep the ad under 45 seconds.',
      pageNumber: null,
    },
  ],
  pageCount: null,
  originalCharacterCount: 80,
  characterCount: 80,
  sourceHash: 'hash',
  status: 'draft',
  requirementsRevision: 1,
  confirmedAt: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

const REQUIREMENT_1: RequirementDto = {
  id: 'rqt_1',
  briefId: 'brf_minto_02',
  orderIndex: 0,
  label: 'Show Minto bottle early',
  rule: 'Show the Minto bottle in the first 3 seconds; say SAVE20 aloud.',
  sourceQuote: 'Show the Minto bottle in the first three seconds.',
  sourceLocator: 'p_1',
  category: 'visual',
  modality: 'visual',
  priority: 'mandatory',
  verificationMode: 'semantic',
  expectedValue: 3000,
  expectedUnit: 'ms',
  operator: 'lte',
  provenance: 'ai',
  quoteVerified: true,
  verificationWarning: null,
  matchedParagraphIds: ['p_1'],
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

const REQUIREMENT_2: RequirementDto = {
  id: 'rqt_2',
  briefId: 'brf_minto_02',
  orderIndex: 1,
  label: 'Duration under 45s',
  rule: 'Keep the ad under 45 seconds.',
  sourceQuote: 'Keep the ad under 45 seconds.',
  sourceLocator: 'p_2',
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
  matchedParagraphIds: ['p_2'],
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-20T00:00:00.000Z',
};

function renderRequirementsRoute() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider initialSession={TEST_SESSION}>
        <MemoryRouter
          initialEntries={['/campaigns/cmp_minto_02/briefs/brf_minto_02/requirements']}
        >
          <Routes>
            <Route path="*" element={<AppRoutes />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

describe('Stage 2 Requirements Workspace UI', () => {
  beforeEach(() => {
    HTMLDialogElement.prototype.showModal = function () { this.open = true; };
    HTMLDialogElement.prototype.close = function () { this.open = false; };
    jest.restoreAllMocks();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('polls queued job until completion, supports split, add, reorder, conflict resolution, and locks on confirm', async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

    const queuedJob: JobDto = {
      id: 'job_01',
      workspaceId: 'ws_01',
      kind: 'extract_requirements',
      resourceType: 'brief_revision',
      resourceId: 'brf_minto_02',
      state: 'queued',
      stepLabel: 'Queued requirements extraction',
      attempts: 0,
      maxAttempts: 3,
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_v1',
      failureCode: null,
      failureMessage: null,
      retryable: false,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
      startedAt: null,
      completedAt: null,
    };

    const succeededJob: JobDto = {
      ...queuedJob,
      state: 'succeeded',
      stepLabel: 'Requirements extracted',
      attempts: 1,
      completedAt: '2026-12-20T00:00:02.000Z',
    };

    const initialPayload: BriefRequirementsResponse = {
      brief: { ...DRAFT_BRIEF, requirementsRevision: 0 },
      requirements: [],
      conflicts: [],
      openQuestions: [],
      latestJob: queuedJob,
    };

    const extractedPayload: BriefRequirementsResponse = {
      brief: DRAFT_BRIEF,
      requirements: [REQUIREMENT_1, REQUIREMENT_2],
      conflicts: [
        {
          id: 'cnf_1',
          summary: 'Conflicting promo codes (SAVE20 vs SAVE15)',
          quotes: ['Say SAVE20 aloud.', 'Display SAVE15 on screen.'],
          locators: ['p_1', 'p_2'],
          question: 'Which discount code should creators use?',
          status: 'unresolved',
          resolutionNote: null,
        },
      ],
      openQuestions: [],
      latestJob: succeededJob,
    };

    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign: CAMPAIGN });
    const getReqsSpy = jest
      .spyOn(apiClient, 'getBriefRequirements')
      .mockResolvedValueOnce(initialPayload)
      .mockResolvedValueOnce(extractedPayload);

    const getJobSpy = jest
      .spyOn(apiClient, 'getJob')
      .mockResolvedValueOnce({ job: succeededJob });

    const patchedResponse: BriefRequirementsResponse = {
      ...extractedPayload,
      brief: { ...DRAFT_BRIEF, requirementsRevision: 2 },
      conflicts: [
        {
          ...extractedPayload.conflicts[0]!,
          status: 'resolved',
          resolutionNote: 'Use SAVE20',
        },
      ],
    };
    const patchSpy = jest
      .spyOn(apiClient, 'patchBriefRequirements')
      .mockResolvedValue(patchedResponse);

    const confirmedResponse: BriefRequirementsResponse = {
      ...patchedResponse,
      brief: {
        ...patchedResponse.brief,
        status: 'confirmed',
        requirementsRevision: 3,
        confirmedAt: '2026-12-20T00:05:00.000Z',
      },
    };
    const confirmSpy = jest
      .spyOn(apiClient, 'confirmBriefRequirements')
      .mockResolvedValue(confirmedResponse);

    renderRequirementsRoute();

    expect(
      await screen.findByText('Queued for extraction')
    ).toBeInTheDocument();

    // Advance fake timers 2s to trigger poll -> succeeded -> reload requirements
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });

    await waitFor(() => {
      expect(getJobSpy).toHaveBeenCalledWith('job_01');
      expect(getReqsSpy).toHaveBeenCalledTimes(2);
    });

    expect(await screen.findByText('Show Minto bottle early')).toBeInTheDocument();
    expect(screen.getByText('Duration under 45s')).toBeInTheDocument();

    // Unresolved conflict disables Confirm requirements
    const confirmBtn = screen.getByRole('button', { name: /confirm requirements/i });
    expect(confirmBtn).toBeDisabled();

    // Split the first compound requirement
    await user.click(screen.getByLabelText('More options for Show Minto bottle early'));
    await user.click(screen.getByRole('button', { name: /split show minto bottle early/i }));
    expect(screen.getByText(/Show Minto bottle early \(part 2\)/i)).toBeInTheDocument();

    // Add a manual requirement
    await user.click(screen.getByRole('button', { name: /add requirement/i }));
    expect(screen.getByRole('dialog', { name: /add requirement/i })).toBeVisible();
    expect(screen.getByLabelText('Requirement name')).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /add requirement/i }));
    await user.type(screen.getByLabelText('Requirement name'), 'Closing frame');
    await user.type(screen.getByLabelText('Description'), 'Show the logo at the end.');
    await user.click(screen.getByRole('button', { name: /apply row/i }));
    expect(screen.getByText('Closing frame')).toBeVisible();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Reorder a row
    await user.click(screen.getByLabelText('More options for Duration under 45s'));
    await user.click(screen.getByRole('button', { name: /move duration under 45s up/i }));

    // Resolve the conflict
    await user.type(
      screen.getByLabelText(/clarification note for conflicting promo codes/i),
      'Use SAVE20'
    );
    await user.click(screen.getByRole('button', { name: /mark resolved/i }));

    expect(confirmBtn).toBeEnabled();

    // Confirm saves dirty edits first, then confirms
    await user.click(confirmBtn);

    await waitFor(() => {
      expect(patchSpy).toHaveBeenCalledTimes(1);
      expect(confirmSpy).toHaveBeenCalledTimes(1);
    });

    expect(await screen.findByRole('heading',{name:'Upload video'})).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /confirm requirements/i })).not.toBeInTheDocument();
  });

  it('shows retry and manual fallback when extraction fails', async () => {
    const user = userEvent.setup();

    const failedJob: JobDto = {
      id: 'job_fail_01',
      workspaceId: 'ws_01',
      kind: 'extract_requirements',
      resourceType: 'brief_revision',
      resourceId: 'brf_minto_02',
      state: 'failed',
      stepLabel: 'Extraction failed',
      attempts: 2,
      maxAttempts: 2,
      modelId: 'openai/gpt-oss-120b',
      promptVersion: 'req_v1',
      failureCode: 'PROVIDER_TIMEOUT',
      failureMessage: 'Requirements extraction timed out.',
      retryable: true,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:05.000Z',
      startedAt: '2026-12-20T00:00:01.000Z',
      completedAt: '2026-12-20T00:00:05.000Z',
    };

    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign: CAMPAIGN });
    jest.spyOn(apiClient, 'getBriefRequirements').mockResolvedValue({
      brief: { ...DRAFT_BRIEF, requirementsRevision: 0 },
      requirements: [],
      conflicts: [],
      openQuestions: [],
      latestJob: failedJob,
    });

    renderRequirementsRoute();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/requirements extraction timed out/i);
    expect(screen.getByRole('button', { name: /retry extraction/i })).toBeInTheDocument();

    // Clicking Continue manually in the error banner adds an editable manual requirement row
    const manualButtons = screen.getAllByRole('button', { name: /continue manually/i });
    await user.click(manualButtons[0]!);

    expect(await screen.findByPlaceholderText(/verbatim phrase from the brief/i)).toBeInTheDocument();
  });

  it('opens original brief modal with full original briefing text and source paragraphs', async () => {
    const user = userEvent.setup();
    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign: CAMPAIGN });
    jest.spyOn(apiClient, 'getBriefRequirements').mockResolvedValue({
      brief: {
        ...DRAFT_BRIEF,
        text: 'Edited summary text.',
        isEdited: true,
      },
      requirements: [REQUIREMENT_1, REQUIREMENT_2],
      conflicts: [],
      openQuestions: [],
      latestJob: null,
    });

    renderRequirementsRoute();

    const viewBtn = await screen.findByRole('button', { name: /view original brief/i });
    await user.click(viewBtn);

    const origModal = screen.getByRole('dialog', { name: /original brief/i });
    expect(origModal).toBeVisible();
    expect(origModal).toHaveTextContent(/Show the Minto bottle in the first three seconds\./);
    expect(origModal).toHaveTextContent(/Keep the ad under 45 seconds\./);

    await user.click(screen.getByRole('button', { name: /paragraphs \(2\)/i }));
    expect(screen.getByRole('region', { name: /original brief paragraphs/i })).toBeInTheDocument();

    await user.click(origModal.querySelector('button[aria-label="Close"]')!);
    expect(screen.queryByRole('dialog', { name: /original brief/i })).not.toBeInTheDocument();
  });
});
