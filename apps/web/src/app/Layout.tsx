import { SignInButton, SignUpButton, UserButton } from '@clerk/react';
import { FREE_TIER_ANALYSIS_LIMIT } from '@retake/contracts';
import { Crown } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { LandingNavBar, RetakeMark } from '@/components/ui/RetakeBrand';
import { useAuth } from '@/features/auth/AuthContext';
import { useOptionalBilling } from '@/features/billing/BillingContext';
import { LandingPage } from '@/features/landing/LandingPage';

const THEME_KEY = 'retake-theme';

function useForceDarkMode() {
  useEffect(() => {
    document.documentElement.classList.add('dark');
    try {
      localStorage.setItem(THEME_KEY, 'dark');
    } catch {
      // Ignore storage errors in restricted contexts.
    }
  }, []);
}

export function Layout({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const billing = useOptionalBilling();
  const location = useLocation();
  useForceDarkMode();
  const headerRef = useRef<HTMLElement>(null);
  const isAuthPage =
    location.pathname.startsWith('/sign-in') || location.pathname.startsWith('/sign-up');
  const isLandingRoute =
    location.pathname === '/welcome' ||
    ((auth.status === 'unauthenticated' || auth.status === 'loading') && !isAuthPage);

  const [pastHero, setPastHero] = useState(false);

  useEffect(() => {
    if (!isLandingRoute) {
      setPastHero(false);
      return;
    }

    const updateFromScroll = () => {
      const heroEl = document.getElementById('landing-hero');
      if (heroEl && heroEl.getBoundingClientRect().height > 0) {
        const rect = heroEl.getBoundingClientRect();
        // Reveal navbar smoothly as hero leaves viewport (including #interactive-preview with scroll-mt-20).
        setPastHero(rect.bottom <= 120);
        return;
      }
      const threshold = Math.max(240, Math.round((window.innerHeight || 800) * 0.72));
      setPastHero((window.scrollY || 0) >= threshold);
    };

    updateFromScroll();

    let observer: IntersectionObserver | null = null;
    const heroEl = document.getElementById('landing-hero');
    if (heroEl && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(updateFromScroll, {
        threshold: [0, 0.05, 0.1, 0.25],
      });
      observer.observe(heroEl);
    }

    window.addEventListener('scroll', updateFromScroll, { passive: true });
    window.addEventListener('resize', updateFromScroll, { passive: true });
    return () => {
      observer?.disconnect();
      window.removeEventListener('scroll', updateFromScroll);
      window.removeEventListener('resize', updateFromScroll);
    };
  }, [isLandingRoute, auth.status, location.pathname]);

  const showHeader = !isLandingRoute || pastHero;

  useEffect(() => {
    if (headerRef.current) {
      headerRef.current.inert = !showHeader;
    }
  }, [showHeader]);

  const planTier = billing?.status?.planTier ?? auth.session?.workspace.planTier ?? 'free';
  const analysisLimit = billing?.status?.analysisLimit ?? FREE_TIER_ANALYSIS_LIMIT;
  const remainingAnalyses = billing?.status?.remainingAnalyses ?? analysisLimit;

  return (
    <div className="min-h-screen w-full flex flex-col bg-canvas text-ink">
      <header
        ref={headerRef}
        aria-hidden={!showHeader}
        className={`${
          isLandingRoute
            ? `fixed top-0 inset-x-0 z-40 transition-all duration-300 ease-out ${
                showHeader
                  ? 'translate-y-0 opacity-100'
                  : '-translate-y-full opacity-0 pointer-events-none'
              }`
            : 'sticky top-0 z-30'
        } border-b border-line-subtle bg-[var(--bg-chrome)] backdrop-blur-md`}
      >
        {isLandingRoute ? (
          <LandingNavBar
            isDark
            isAuthenticated={auth.status === 'authenticated'}
            clerkEnabled={auth.clerkEnabled}
            showSignInLink
          />
        ) : (
          <div className="flex w-full flex-wrap items-center justify-between gap-x-2 gap-y-1.5 px-3 sm:px-6 lg:px-8 min-h-14 sm:min-h-16 py-2 md:py-0">
            <Link
              to="/"
              aria-label="Retake"
              className="order-1 inline-flex items-center gap-2 min-h-[40px] md:min-h-[44px] px-1 text-[16px] font-medium tracking-[-0.015em] text-ink whitespace-nowrap rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent shrink-0"
            >
              <RetakeMark className="h-6 w-6 shrink-0" />
              <span>Retake</span>
            </Link>

            {auth.status === 'authenticated' ? (
              <nav
                aria-label="Primary navigation"
                className="order-3 w-full flex items-center gap-1 border-t border-line-subtle pt-1.5 md:order-2 md:w-auto md:flex-1 md:border-t-0 md:pt-0 md:ml-3 min-w-0"
              >
                <Link
                  to="/"
                  className={`inline-flex items-center min-h-[40px] md:min-h-[38px] px-2.5 sm:px-3 rounded-[9px] text-[13px] sm:text-[14px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    location.pathname === '/'
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  Campaigns
                </Link>
                <Link
                  to="/campaigns/new"
                  className={`inline-flex items-center min-h-[40px] md:min-h-[38px] px-2.5 sm:px-3 rounded-[9px] text-[13px] sm:text-[14px] font-medium whitespace-nowrap transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] ${
                    location.pathname === '/campaigns/new'
                      ? 'bg-[var(--bg-subtle)] text-[var(--text-primary)] border border-[var(--border-subtle)]'
                      : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-subtle)]'
                  }`}
                >
                  New campaign
                </Link>
              </nav>
            ) : null}

            <div className="order-2 md:order-3 flex items-center gap-1.5 sm:gap-3 shrink-0">
              {auth.status === 'authenticated' && billing ? (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={billing.openUpgradeModal}
                    aria-label="Workspace plan and usage"
                    className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[12px] font-medium tabular-nums transition-colors ${
                      planTier === 'pro'
                        ? 'border-[var(--success-border)] bg-[var(--success-subtle)] text-[var(--success-text)]'
                        : 'border-line-subtle bg-subtle text-secondary hover:text-ink'
                    }`}
                  >
                    <Crown className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{planTier === 'pro' ? 'Pro' : 'Free'}</span>
                    <span className="hidden sm:inline opacity-80">
                      &middot; {remainingAnalyses}/{analysisLimit} left
                    </span>
                  </button>
                  {planTier === 'free' ? (
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      onClick={billing.openUpgradeModal}
                    >
                      Upgrade
                    </Button>
                  ) : null}
                </div>
              ) : null}

              {auth.session?.user.isDevUser ? (
                <span
                  className="hidden lg:inline-flex items-center rounded-md bg-subtle px-2 py-0.5 text-[11px] font-medium text-secondary border border-line-subtle whitespace-nowrap"
                  title={auth.session.workspace.name}
                >
                  Local dev
                </span>
              ) : null}

              {auth.clerkEnabled ? (
                auth.status === 'authenticated' ? (
                  <div className="inline-flex items-center min-h-[36px]">
                    <UserButton />
                  </div>
                ) : auth.status === 'unauthenticated' ? (
                  <div className="flex items-center gap-1.5">
                    <SignInButton mode="modal">
                      <Button type="button" variant="secondary" size="sm">
                        Sign in
                      </Button>
                    </SignInButton>
                    <SignUpButton mode="modal">
                      <Button type="button" variant="primary" size="sm">
                        Sign up
                      </Button>
                    </SignUpButton>
                  </div>
                ) : null
              ) : null}
            </div>
          </div>
        )}
      </header>

      <main
        className={`relative flex-1 w-full ${
          isLandingRoute || isAuthPage ? '' : 'px-4 sm:px-6 lg:px-8 py-5 sm:py-6 overflow-x-clip'
        }`}
      >
        {!isLandingRoute && !isAuthPage ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-[340px] w-[900px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(194,192,210,0.08)_0%,rgba(8,9,12,0)_70%)] blur-2xl"
          />
        ) : null}
        {auth.status === 'loading' ? null : auth.status === 'error' ? (
          <div className="w-full max-w-2xl px-4 sm:px-6 lg:px-8 py-6">
            <Alert
              tone="error"
              title="Workspace session unavailable"
              actions={
                <Button variant="secondary" onClick={auth.retry}>
                  Retry connection
                </Button>
              }
            >
              <p>{auth.errorMessage ?? 'Could not establish a workspace session.'}</p>
            </Alert>
          </div>
        ) : auth.status === 'unauthenticated' && !isAuthPage ? (
          <LandingPage />
        ) : (
          children
        )}
      </main>

      {auth.session ? (
        <footer className="border-t border-line-subtle px-4 sm:px-6 lg:px-8 py-2.5 text-[12px] text-muted flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span>Retake workspace</span>
            {auth.session.user.isDevUser ? (
              <span className="rounded bg-subtle px-2 py-0.5 text-[11px] font-medium text-secondary border border-line-subtle shrink-0">
                Local dev
              </span>
            ) : null}
          </div>
          {location.pathname !== '/welcome' ? (
            <Link
              to="/welcome"
              className="font-medium text-secondary hover:text-ink transition-colors whitespace-nowrap"
            >
              Product overview
            </Link>
          ) : (
            <Link
              to="/"
              className="font-medium text-accent-text hover:underline whitespace-nowrap"
            >
              Back to campaigns
            </Link>
          )}
        </footer>
      ) : null}
    </div>
  );
}
