import type {
  AuthSessionResponse,
  BriefRevisionDto,
  CampaignDto,
  ExtractedBriefPreview,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppRoutes } from '@/app/App';
import { AuthProvider } from '@/features/auth/AuthContext';
import { ApiClientError, apiClient } from '@/lib/api-client';

const TEST_SESSION: AuthSessionResponse = {
  user: {
    id: 'usr_test_01',
    displayName: 'Reviewer',
    isDevUser: true,
  },
  workspace: {
    id: 'ws_test_01',
    name: 'Test Workspace',
    role: 'owner',
  },
  csrfToken: 'csrf_test_token',
  authMode: 'dev',
};

function renderAt(initialRoute: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider initialSession={TEST_SESSION}>
        <MemoryRouter initialEntries={[initialRoute]}>
          <Routes>
            <Route path="*" element={<AppRoutes />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

describe('Stage 1 Brief Intake UI', () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it('supports keyboard tab switching, validates empty paste, saves pasted brief, and reopens after refresh', async () => {
    const user = userEvent.setup();

    const savedCampaign: CampaignDto = {
      id: 'cmp_minto_01',
      workspaceId: TEST_SESSION.workspace.id,
      ownerId: TEST_SESSION.user.id,
      title: 'Minto Summer Launch',
      brandName: 'Minto',
      creatorName: null,
      creatorEmail: null,
      currentBriefId: 'brf_minto_01',
      currentBrief: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };

    const savedBrief: BriefRevisionDto = {
      id: 'brf_minto_01',
      workspaceId: TEST_SESSION.workspace.id,
      campaignId: 'cmp_minto_01',
      revision: 1,
      sourceType: 'paste',
      originalFilename: null,
      mimeType: 'text/plain',
      fileSizeBytes: 128,
      originalText: 'Say SAVE20 aloud. Keep the ad under 45 seconds.',
      text: 'Say SAVE20 aloud. Keep the ad under 45 seconds.',
      isEdited: false,
      paragraphs: [
        {
          id: 'p_1',
          text: 'Say SAVE20 aloud. Keep the ad under 45 seconds.',
          pageNumber: null,
        },
      ],
      pageCount: null,
      originalCharacterCount: 47,
      characterCount: 47,
      sourceHash: 'abc123',
      status: 'draft',
      requirementsRevision: 0,
      confirmedAt: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };

    const createCampaignSpy = jest
      .spyOn(apiClient, 'createCampaign')
      .mockResolvedValue({ campaign: savedCampaign });
    const saveBriefSpy = jest
      .spyOn(apiClient, 'saveBriefForCampaign')
      .mockResolvedValue({ brief: savedBrief });
    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign: savedCampaign });
    jest.spyOn(apiClient, 'getBrief').mockResolvedValue({ brief: savedBrief });

    renderAt('/campaigns/new');

    expect(screen.getByRole('heading', { name: /add your brief/i })).toBeInTheDocument();
    expect(screen.getByText('Brief')).toHaveAttribute('aria-current', 'step');

    const titleInput = screen.getByLabelText(/campaign title/i);
    const brandInput = screen.getByLabelText(/brand name/i);
    await user.type(titleInput, 'Minto Summer Launch');
    await user.type(brandInput, 'Minto');

    // Keyboard activation across segmented tabs
    const uploadTab = screen.getByRole('tab', { name: /upload document/i });
    const pasteTab = screen.getByRole('tab', { name: /paste text/i });
    await user.click(uploadTab);
    await user.keyboard('{ArrowRight}');
    expect(pasteTab).toHaveAttribute('aria-selected', 'true');

    // Whitespace-only paste produces accessible alert error without calling API
    const pasteTextarea = screen.getByLabelText(/campaign brief text/i);
    await user.type(pasteTextarea, '   ');
    await user.click(screen.getByRole('button', { name: /save brief/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/cannot be empty or whitespace only/i);
    expect(createCampaignSpy).not.toHaveBeenCalled();

    // Enter real brief text and verify live character count
    await user.clear(pasteTextarea);
    await user.type(pasteTextarea, 'Say SAVE20 aloud. Keep the ad under 45 seconds.');
    expect(screen.getByText(/47 \/ 60,000 characters/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save brief/i }));

    await waitFor(() => {
      expect(screen.getByText('Brief saved')).toBeInTheDocument();
    });
    expect(createCampaignSpy).toHaveBeenCalledTimes(1);
    expect(saveBriefSpy).toHaveBeenCalledTimes(1);

    // Follow the reopen link and verify persisted brief loads
    await user.click(screen.getByRole('link', { name: /open saved brief/i }));
    expect(await screen.findByRole('heading', { name: 'Minto Summer Launch' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: /saved brief text/i })).toHaveTextContent(
      'Say SAVE20 aloud. Keep the ad under 45 seconds.'
    );
  });

  it('preserves typed campaign fields on recoverable upload error and lets reviewer edit extracted brief before save', async () => {
    const user = userEvent.setup();

    const extractSpy = jest.spyOn(apiClient, 'extractBriefWithProgress');
    extractSpy.mockRejectedValueOnce(
      new ApiClientError({
        status: 422,
        code: 'BRIEF_NO_TEXT',
        message: 'We could not read text from this file. Paste the brief or upload a searchable PDF.',
      })
    );

    const preview: ExtractedBriefPreview = {
      stagedUploadId: 'stg_01',
      sourceType: 'pdf',
      originalFilename: 'minto.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 2048,
      originalText: 'Show the Minto bottle in the first three seconds.',
      paragraphs: [
        {
          id: 'p_1_1',
          text: 'Show the Minto bottle in the first three seconds.',
          pageNumber: 1,
        },
      ],
      pageCount: 1,
      characterCount: 48,
      sourceHash: 'hash_01',
      expiresAt: '2026-12-20T01:00:00.000Z',
    };
    extractSpy.mockRejectedValueOnce(new ApiClientError({
      status: 500, code: 'INTERNAL_ERROR', message: 'Upload service unavailable.', retryable: true,
    }));
    extractSpy.mockResolvedValueOnce(preview);

    const campaign: CampaignDto = {
      id: 'cmp_pdf_01',
      workspaceId: TEST_SESSION.workspace.id,
      ownerId: TEST_SESSION.user.id,
      title: 'Minto PDF Cut',
      brandName: 'Minto',
      creatorName: null,
      creatorEmail: null,
      currentBriefId: 'brf_pdf_01',
      currentBrief: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };

    const brief: BriefRevisionDto = {
      id: 'brf_pdf_01',
      workspaceId: TEST_SESSION.workspace.id,
      campaignId: 'cmp_pdf_01',
      revision: 1,
      sourceType: 'pdf',
      originalFilename: 'minto.pdf',
      mimeType: 'application/pdf',
      fileSizeBytes: 2048,
      originalText: preview.originalText,
      text: `${preview.originalText} Say SAVE20 aloud.`,
      isEdited: true,
      paragraphs: preview.paragraphs,
      pageCount: 1,
      originalCharacterCount: preview.originalText.length,
      characterCount: `${preview.originalText} Say SAVE20 aloud.`.length,
      sourceHash: 'hash_01',
      status: 'draft',
      requirementsRevision: 0,
      confirmedAt: null,
      createdAt: '2026-12-20T00:00:00.000Z',
      updatedAt: '2026-12-20T00:00:00.000Z',
    };

    jest.spyOn(apiClient, 'createCampaign').mockResolvedValue({ campaign });
    const saveSpy = jest.spyOn(apiClient, 'saveBriefForCampaign').mockResolvedValue({ brief });

    renderAt('/campaigns/new');

    await user.type(screen.getByLabelText(/campaign title/i), 'Minto PDF Cut');
    await user.type(screen.getByLabelText(/brand name/i), 'Minto');

    await user.click(screen.getByLabelText(/review text first/i));
    const fileInput = screen.getByLabelText(/select campaign brief file/i) as HTMLInputElement;
    const scannedFile = new File(['%PDF-1.4'], 'scanned.pdf', { type: 'application/pdf' });
    await user.upload(fileInput, scannedFile);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/we could not read text from this file/i);
    expect(screen.getByRole('button', { name: /switch to paste text/i })).toBeInTheDocument();
    // Typed inputs preserved
    expect(screen.getByLabelText(/campaign title/i)).toHaveValue('Minto PDF Cut');
    expect(screen.getByLabelText(/brand name/i)).toHaveValue('Minto');

    // Now upload a valid searchable PDF
    const goodFile = new File(['%PDF-1.4 searchable'], 'minto.pdf', { type: 'application/pdf' });
    expect(screen.queryByRole('button', { name: /retry upload/i })).not.toBeInTheDocument();
    await user.upload(fileInput, goodFile);
    await user.click(await screen.findByRole('button', { name: /retry upload/i }));
    expect(extractSpy.mock.calls[2]?.[0].file).toBe(goodFile);
    expect(screen.getByLabelText(/campaign title/i)).toHaveValue('Minto PDF Cut');
    expect(screen.getByLabelText(/brand name/i)).toHaveValue('Minto');

    expect(await screen.findByRole('region', { name: /extracted brief preview/i })).toHaveTextContent(
      'p.1 · p_1_1'
    );

    const editableArea = screen.getByLabelText(/brief text to save/i);
    await user.type(editableArea, ' Say SAVE20 aloud.');
    expect(screen.getByRole('button', { name: /reset to extracted text/i })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /save brief/i }));

    await waitFor(() => {
      expect(screen.getByText('Brief saved')).toBeInTheDocument();
    });
    expect(saveSpy).toHaveBeenCalledWith(
      'cmp_pdf_01',
      {
        sourceType: 'staged_upload',
        stagedUploadId: 'stg_01',
        text: 'Show the Minto bottle in the first three seconds. Say SAVE20 aloud.',
      },
      expect.any(String)
    );
  });

  it('prevents duplicate submissions on rapid double click', async () => {
    const user = userEvent.setup();

    let resolveCreate!: (value: { campaign: CampaignDto }) => void;
    const createPromise = new Promise<{ campaign: CampaignDto }>((resolve) => {
      resolveCreate = resolve;
    });

    const createSpy = jest
      .spyOn(apiClient, 'createCampaign')
      .mockReturnValueOnce(createPromise);

    jest.spyOn(apiClient, 'saveBriefForCampaign').mockResolvedValue({
      brief: {
        id: 'brf_dup_01',
        workspaceId: TEST_SESSION.workspace.id,
        campaignId: 'cmp_dup_01',
        revision: 1,
        sourceType: 'paste',
        originalFilename: null,
        mimeType: 'text/plain',
        fileSizeBytes: 20,
        originalText: 'Say SAVE20 aloud.',
        text: 'Say SAVE20 aloud.',
        isEdited: false,
        paragraphs: [{ id: 'p_1', text: 'Say SAVE20 aloud.', pageNumber: null }],
        pageCount: null,
        originalCharacterCount: 17,
        characterCount: 17,
        sourceHash: 'hash',
        status: 'draft',
        requirementsRevision: 0,
        confirmedAt: null,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      },
    });

    renderAt('/campaigns/new');

    await user.type(screen.getByLabelText(/campaign title/i), 'Double Click Test');
    await user.click(screen.getByRole('tab', { name: /paste text/i }));
    await user.type(screen.getByLabelText(/campaign brief text/i), 'Say SAVE20 aloud.');

    const submitBtn = screen.getByRole('button', { name: /save brief/i });
    await user.dblClick(submitBtn);

    expect(createSpy).toHaveBeenCalledTimes(1);

    resolveCreate({
      campaign: {
        id: 'cmp_dup_01',
        workspaceId: TEST_SESSION.workspace.id,
        ownerId: TEST_SESSION.user.id,
        title: 'Double Click Test',
        brandName: null,
        creatorName: null,
        creatorEmail: null,
        currentBriefId: 'brf_dup_01',
        currentBrief: null,
        createdAt: '2026-12-20T00:00:00.000Z',
        updatedAt: '2026-12-20T00:00:00.000Z',
      },
    });

    expect(await screen.findByText('Brief saved')).toBeInTheDocument();
  });
});
