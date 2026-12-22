import type {
  AuthSessionResponse,
  BillingStatusResponse,
  BriefRequirementsResponse,
  BriefRevisionDto,
  CampaignDto,
  CreateRazorpayOrderResponse,
  RequirementDto,
  SampleDemoResponse,
  VerifyRazorpayPaymentResponse,
  VideoVersionDto,
} from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AppRoutes } from '@/app/App';
import { AuthProvider } from '@/features/auth/AuthContext';
import { ApiClientError, apiClient } from '@/lib/api-client';

const mockClerkAuthState = {
  isLoaded: true,
  isSignedIn: false as boolean | undefined,
  userId: null as string | null,
  getToken: jest.fn(async () => 'jwt_clerk_test'),
};

jest.mock('@clerk/react', () => ({
  ClerkProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAuth: () => mockClerkAuthState,
  SignIn: () => <div data-testid="clerk-signin-page">Clerk SignIn Page</div>,
  SignUp: () => <div data-testid="clerk-signup-page">Clerk SignUp Page</div>,
  SignInButton: ({ children }: { children?: ReactNode }) => (
    <span data-testid="clerk-signin-button">{children}</span>
  ),
  SignUpButton: ({ children }: { children?: ReactNode }) => (
    <span data-testid="clerk-signup-button">{children}</span>
  ),
  UserButton: () => (
    <button type="button" data-testid="clerk-user-button">
      Clerk Account
    </button>
  ),
}));

const CLERK_SESSION_FREE: AuthSessionResponse = {
  user: {
    id: 'usr_clerk_alice',
    displayName: 'Alice Creator Ops',
    email: 'alice@agency.com',
    isDevUser: false,
  },
  workspace: {
    id: 'ws_clerk_alice',
    name: "Alice Creator Ops's Workspace",
    role: 'owner',
    planTier: 'free',
  },
  csrfToken: 'csrf_clerk_alice',
  authMode: 'clerk',
};

function makeBilling(overrides: Partial<BillingStatusResponse> = {}): BillingStatusResponse {
  return {
    workspaceId: 'ws_clerk_alice',
    planTier: 'free',
    analysisLimit: 3,
    analysesCompleted: 1,
    analysesReserved: 0,
    remainingAnalyses: 2,
    freeSampleLimit: 1,
    freeSampleUsed: 0,
    razorpayConfigured: true,
    razorpayKeyId: 'rzp_test_123456',
    proPriceDisplay: '$49/mo',
    proCurrency: 'USD',
    proAmountSubunits: 4900,
    upgradedAt: null,
    ...overrides,
  };
}

function renderWithApp({
  initialEntry = '/',
  clerkEnabled = true,
  initialSession,
}: {
  initialEntry?: string;
  clerkEnabled?: boolean;
  initialSession?: AuthSessionResponse;
}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <AuthProvider
        clerkEnabled={clerkEnabled}
        {...(initialSession ? { initialSession } : {})}
      >
        <MemoryRouter initialEntries={[initialEntry]}>
          <Routes>
            <Route path="*" element={<AppRoutes />} />
          </Routes>
        </MemoryRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}

describe('Clerk authentication gate, Free vs Pro limits, and Razorpay Test checkout UI', () => {
  beforeEach(() => {
    localStorage.removeItem('retake-theme');
    document.documentElement.classList.remove('dark');
    Object.defineProperty(window, 'scrollY', { value: 0, writable: true, configurable: true });
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    jest.restoreAllMocks();
    mockClerkAuthState.isLoaded = true;
    mockClerkAuthState.isSignedIn = false;
    mockClerkAuthState.userId = null;
    delete window.Razorpay;
  });

  it('shows the Clerk sign-in landing page with Plasma only in the hero, hides navbar until scrolled past hero, supports interactive preview tabs, and suppresses workspace fetches', async () => {
    const user = userEvent.setup();
    mockClerkAuthState.isSignedIn = false;
    mockClerkAuthState.userId = null;

    const campaignsSpy = jest
      .spyOn(apiClient, 'listCampaigns')
      .mockResolvedValue({ items: [], nextCursor: null });

    const { container } = renderWithApp({ initialEntry: '/', clerkEnabled: true });

    expect(
      await screen.findByText(/Spot every brief miss/i)
    ).toBeInTheDocument();
    expect(screen.getByText(/before a cut goes live/i)).toBeInTheDocument();
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Plasma renders strictly inside the #landing-hero section
    const heroEl = container.querySelector('#landing-hero');
    expect(heroEl).toBeInTheDocument();
    expect(heroEl?.querySelector('.plasma-canvas')).toBeInTheDocument();

    // Navbar stays hidden while inside the Hero section
    const headerEl = container.querySelector('header');
    expect(headerEl).toHaveAttribute('aria-hidden', 'true');

    // Simulate scrolling past the Hero section -> header glides into view
    Object.defineProperty(window, 'scrollY', { value: 920, writable: true, configurable: true });
    fireEvent.scroll(window);

    await waitFor(() => {
      expect(container.querySelector('header')).toHaveAttribute('aria-hidden', 'false');
    });

    expect(screen.getByText(/Sign in to Retake/i)).toBeInTheDocument();
    expect(screen.getByText(/From campaign brief to approved creator email/i)).toBeInTheDocument();
    expect(screen.getAllByText(/\$49\/mo/i).length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('clerk-signin-button').length).toBeGreaterThan(0);
    expect(screen.getAllByTestId('clerk-signup-button').length).toBeGreaterThan(0);
    expect(campaignsSpy).not.toHaveBeenCalled();

    // Toggle theme from default dark -> light and back cleanly once scrolled navbar is visible
    await user.click(screen.getByRole('switch', { name: /Switch to light mode/i }));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
    await user.click(screen.getByRole('switch', { name: /Switch to dark mode/i }));
    expect(document.documentElement.classList.contains('dark')).toBe(true);

    // Switch interactive workbench preview via timeline marker & creator email draft tab
    await user.click(screen.getByRole('button', { name: /Jump to On-screen code SAVE20/i }));
    expect(screen.getByText(/Promo overlay reads SAVE20/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Creator draft preview/i }));
    expect(screen.getByText(/1 internal note excluded automatically/i)).toBeInTheDocument();
    expect(screen.getByText(/Discuss revised budget with finance\./i)).toBeInTheDocument();
  });

  it('renders /welcome overview for authenticated users with Open workspace & sample CTAs', async () => {
    jest.spyOn(apiClient, 'getBillingStatus').mockResolvedValue(makeBilling());

    renderWithApp({
      initialEntry: '/welcome',
      initialSession: CLERK_SESSION_FREE,
    });

    const links = await screen.findAllByRole('link', { name: /Open workspace/i });
    expect(links.length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: /Try free sample/i })).toBeInTheDocument();
  });

  it('renders /sign-in Clerk route when navigated while signed out', async () => {
    mockClerkAuthState.isSignedIn = false;
    mockClerkAuthState.userId = null;

    renderWithApp({ initialEntry: '/sign-in', clerkEnabled: true });

    expect(await screen.findByTestId('clerk-signin-page')).toBeInTheDocument();
  });

  it('displays Free tier 2/3 quota pill, launches free sample outside quota, and upgrades cleanly via Razorpay $49 USD modal', async () => {
    const user = userEvent.setup();
    mockClerkAuthState.isSignedIn = true;
    mockClerkAuthState.userId = 'user_clerk_123';

    jest.spyOn(apiClient, 'getSession').mockResolvedValue(CLERK_SESSION_FREE);
    jest.spyOn(apiClient, 'listCampaigns').mockResolvedValue({ items: [], nextCursor: null });

    let currentBilling = makeBilling({
      analysesCompleted: 1,
      remainingAnalyses: 2,
      freeSampleUsed: 0,
    });
    jest.spyOn(apiClient, 'getBillingStatus').mockImplementation(async () => currentBilling);

    const sampleResponse: SampleDemoResponse = {
      campaignId: 'cmp_sample_01',
      videoId: 'vid_sample_01',
      runId: 'run_sample_01',
      alreadyCreated: false,
      billing: makeBilling({
        analysesCompleted: 1,
        remainingAnalyses: 2,
        freeSampleUsed: 1,
      }),
    };
    const launchSampleSpy = jest
      .spyOn(apiClient, 'launchSampleDemo')
      .mockResolvedValue(sampleResponse);

    const orderResponse: CreateRazorpayOrderResponse = {
      orderId: 'order_rzp_test_01',
      amount: 4900,
      currency: 'USD',
      keyId: 'rzp_test_123456',
      workspaceId: 'ws_clerk_alice',
      receipt: 'rcpt_01',
      planTier: 'pro',
      description: 'Retake Pro Workspace (50 analyses · $49/mo)',
      prefillName: 'Alice Creator Ops',
      prefillEmail: 'alice@agency.com',
    };
    const createOrderSpy = jest.spyOn(apiClient, 'createProOrder').mockResolvedValue(orderResponse);

    const upgradedBilling = makeBilling({
      planTier: 'pro',
      analysisLimit: 50,
      analysesCompleted: 1,
      remainingAnalyses: 49,
      upgradedAt: '2026-12-21T00:00:00.000Z',
    });
    const verifyResponse: VerifyRazorpayPaymentResponse = {
      verified: true,
      paymentId: 'pay_rzp_test_01',
      orderId: 'order_rzp_test_01',
      billing: upgradedBilling,
    };
    const verifySpy = jest
      .spyOn(apiClient, 'verifyRazorpayPayment')
      .mockImplementation(async () => {
        currentBilling = upgradedBilling;
        return verifyResponse;
      });

    window.Razorpay = class FakeRazorpay {
      private readonly opts: Record<string, unknown>;
      constructor(opts: Record<string, unknown>) {
        this.opts = opts;
      }
      open() {
        const handler = this.opts['handler'] as
          | ((res: {
              razorpay_order_id: string;
              razorpay_payment_id: string;
              razorpay_signature: string;
            }) => void)
          | undefined;
        handler?.({
          razorpay_order_id: 'order_rzp_test_01',
          razorpay_payment_id: 'pay_rzp_test_01',
          razorpay_signature: 'sig_hmac_test_01',
        });
      }
    };

    renderWithApp({ initialEntry: '/', clerkEnabled: true });

    // Authenticated header renders Clerk UserButton + Free quota pill (2/3 left)
    expect(await screen.findByTestId('clerk-user-button')).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /Workspace plan and usage/i })
    ).toHaveTextContent(/2\s*\/\s*3\s*left/i);

    // Open plan & Razorpay upgrade modal
    await user.click(screen.getByRole('button', { name: /Upgrade/i }));
    expect(await screen.findByText(/Workspace plan & limits/i)).toBeInTheDocument();
    expect(screen.getByText(/2 of 3 analyses remaining/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upgrade to Pro \(\$49\/mo\)/i })).toBeInTheDocument();

    // Run Razorpay $49 USD checkout flow -> verifies signature -> updates Pro state cleanly
    await user.click(screen.getByRole('button', { name: /Upgrade to Pro \(\$49\/mo\)/i }));

    await waitFor(() => {
      expect(createOrderSpy).toHaveBeenCalledTimes(1);
      expect(verifySpy).toHaveBeenCalledWith({
        razorpay_order_id: 'order_rzp_test_01',
        razorpay_payment_id: 'pay_rzp_test_01',
        razorpay_signature: 'sig_hmac_test_01',
      });
    });

    expect(await screen.findByText(/Upgraded to Pro\. 50 total analyses unlocked\./i)).toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: /Workspace plan and usage/i })
    ).toHaveTextContent(/49\s*\/\s*50\s*left/i);

    // Close upgrade dialog and verify Free Sample button works on empty campaigns page
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await user.click(screen.getByRole('button', { name: /Try free sample/i }));
    await waitFor(() => {
      expect(launchSampleSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('shows paywall alert and Free Sample fallback when analysis run hits 402 QUOTA_EXCEEDED', async () => {
    const user = userEvent.setup();

    const campaign: CampaignDto = {
      id: 'cmp_q',
      workspaceId: 'ws_clerk_alice',
      ownerId: 'usr_clerk_alice',
      title: 'Quota Exhausted Test',
      brandName: 'Minto',
      creatorName: null,
      creatorEmail: null,
      currentBriefId: 'brf_q',
      currentBrief: null,
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
    };
    const brief: BriefRevisionDto = {
      id: 'brf_q',
      workspaceId: 'ws_clerk_alice',
      campaignId: 'cmp_q',
      revision: 1,
      sourceType: 'paste',
      originalFilename: null,
      mimeType: 'text/plain',
      fileSizeBytes: 25,
      originalText: 'Under 30s.',
      text: 'Under 30s.',
      isEdited: false,
      paragraphs: [{ id: 'p_1', text: 'Under 30s.', pageNumber: null }],
      pageCount: null,
      originalCharacterCount: 10,
      characterCount: 10,
      sourceHash: 'hash',
      status: 'confirmed',
      requirementsRevision: 1,
      confirmedAt: '2026-12-21T00:00:00.000Z',
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
    };
    const reqItem: RequirementDto = {
      id: 'rqt_q1',
      briefId: 'brf_q',
      orderIndex: 0,
      label: 'Under 30s',
      rule: 'Under 30s.',
      sourceQuote: 'Under 30s.',
      sourceLocator: 'p_1',
      category: 'duration',
      modality: 'metadata',
      priority: 'mandatory',
      verificationMode: 'deterministic',
      expectedValue: 30_000,
      expectedUnit: 'ms',
      operator: 'lt',
      provenance: 'ai',
      quoteVerified: true,
      verificationWarning: null,
      matchedParagraphIds: ['p_1'],
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
    };
    const reqPayload: BriefRequirementsResponse = {
      brief,
      requirements: [reqItem],
      conflicts: [],
      openQuestions: [],
      latestJob: null,
    };
    const readyVideo: VideoVersionDto = {
      id: 'vid_q1',
      workspaceId: 'ws_clerk_alice',
      campaignId: 'cmp_q',
      version: 1,
      originalFilename: 'cut-q.mp4',
      mimeType: 'video/mp4',
      declaredSizeBytes: 1_000_000,
      actualSizeBytes: 1_000_000,
      sha256: null,
      processingState: 'ready',
      failureCode: null,
      failureMessage: null,
      metadata: {
        containerFormat: 'mp4',
        videoCodec: 'h264',
        audioCodec: 'aac',
        hasAudio: true,
        durationMs: 12_000,
        codedWidth: 1080,
        codedHeight: 1920,
        displayWidth: 1080,
        displayHeight: 1920,
        rotation: 0,
        orientation: 'portrait',
        fps: 30,
        bitrateBps: 1_000_000,
        audioSampleRateHz: 48_000,
        audioChannels: 2,
      },
      uploadExpiresAt: '2026-12-21T01:00:00.000Z',
      validatedAt: '2026-12-21T00:00:00.000Z',
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:00:00.000Z',
    };

    jest.spyOn(apiClient, 'getBillingStatus').mockResolvedValue(
      makeBilling({
        analysesCompleted: 2,
        remainingAnalyses: 1,
        freeSampleUsed: 0,
      })
    );
    jest.spyOn(apiClient, 'getCampaign').mockResolvedValue({ campaign });
    jest.spyOn(apiClient, 'getBriefRequirements').mockResolvedValue(reqPayload);
    jest.spyOn(apiClient, 'listCampaignVideos').mockResolvedValue({ items: [readyVideo] });
    jest.spyOn(apiClient, 'listCampaignRuns').mockResolvedValue({ items: [] });
    jest.spyOn(apiClient, 'getVideoPlaybackUrl').mockResolvedValue({
      videoId: 'vid_q1',
      playbackUrl: '/api/v1/storage/playback/signed_q1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
      durationMs: 12_000,
    });
    jest
      .spyOn(apiClient, 'createAnalysisRun')
      .mockRejectedValue(
        new ApiClientError({
          status: 402,
          code: 'QUOTA_EXCEEDED',
          message: 'Free workspace limit of 3 analyses reached.',
        })
      );

    renderWithApp({
      initialEntry: '/campaigns/cmp_q/briefs/brf_q/video',
      initialSession: CLERK_SESSION_FREE,
    });

    expect(await screen.findByText(/1 of 3 left/i)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Analyze video/i }));

    expect(await screen.findByText(/Analysis limit reached/i)).toBeInTheDocument();
    expect(screen.getByText(/Free workspace limit of 3 analyses reached\./i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Upgrade to Pro \(\$49\/mo\)/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Try free sample/i })).toBeInTheDocument();
  });
});
