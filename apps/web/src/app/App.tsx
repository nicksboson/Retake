import { SignIn, SignUp } from '@clerk/react';
import type { AuthSessionResponse } from '@retake/contracts';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/features/auth/AuthContext';
import { Plasma } from '@/components/ui/Plasma';
import { BillingProvider } from '@/features/billing/BillingContext';
import { CampaignDetailPage } from '@/features/campaigns/CampaignDetailPage';
import { CampaignsListPage } from '@/features/campaigns/CampaignsListPage';
import { NewCampaignPage } from '@/features/campaigns/NewCampaignPage';
import { LandingPage } from '@/features/landing/LandingPage';
import { RequirementsPage } from '@/features/requirements/RequirementsPage';
import { VideoUploadPage } from '@/features/videos/VideoUploadPage';
import { RunResultsPage } from '@/features/review/RunResultsPage';
import { useDocumentDarkMode } from '@/lib/use-dark-mode';
import { Layout } from './Layout';

function AuthBackdropShell({ children }: { children: ReactNode }) {
  const isDark = useDocumentDarkMode();
  return (
    <div className="relative w-full min-h-[calc(100vh-4rem)] overflow-hidden flex items-center justify-center px-4 py-10">
      <div aria-hidden="true" className="pointer-events-none absolute inset-0">
        <Plasma
          color={isDark ? '#c2c0d2' : '#4a5268'}
          speed={0.8}
          scale={1}
          softness={0.55}
          shine={0.9}
          brightness={isDark ? 0.95 : 0.85}
          quality={0.65}
          fade={0.25}
          opacity={isDark ? 0.7 : 0.4}
          lightMode={!isDark}
        />
      </div>
      <div className="relative z-10">{children}</div>
    </div>
  );
}

function ClerkSignInRoute() {
  const auth = useAuth();
  if (!auth.clerkEnabled) {
    return <Navigate to="/" replace />;
  }
  if (auth.status === 'authenticated') {
    return <Navigate to="/" replace />;
  }
  return (
    <AuthBackdropShell>
      <SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" />
    </AuthBackdropShell>
  );
}

function ClerkSignUpRoute() {
  const auth = useAuth();
  if (!auth.clerkEnabled) {
    return <Navigate to="/" replace />;
  }
  if (auth.status === 'authenticated') {
    return <Navigate to="/" replace />;
  }
  return (
    <AuthBackdropShell>
      <SignUp routing="path" path="/sign-up" signInUrl="/sign-in" />
    </AuthBackdropShell>
  );
}

export function AppRoutes() {
  return (
    <BillingProvider>
      <Layout>
        <Routes>
          <Route path="/sign-in/*" element={<ClerkSignInRoute />} />
          <Route path="/sign-up/*" element={<ClerkSignUpRoute />} />
          <Route path="/welcome" element={<LandingPage />} />
          <Route path="/" element={<CampaignsListPage />} />
          <Route path="/campaigns/new" element={<NewCampaignPage />} />
          <Route path="/campaigns/:id" element={<CampaignDetailPage />} />
          <Route path="/campaigns/:id/briefs/:briefId" element={<CampaignDetailPage />} />
          <Route
            path="/campaigns/:id/briefs/:briefId/requirements"
            element={<RequirementsPage />}
          />
          <Route
            path="/campaigns/:id/briefs/:briefId/video"
            element={<VideoUploadPage />}
          />
          <Route path="/campaigns/:id/video" element={<VideoUploadPage />} />
          <Route
            path="/campaigns/:id/videos/:videoId/review"
            element={<RunResultsPage />}
          />
          <Route path="/campaigns/:id/runs/:runId/review" element={<RunResultsPage />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Layout>
    </BillingProvider>
  );
}

export function App({
  initialSession,
  clerkEnabled = false,
}: {
  initialSession?: AuthSessionResponse;
  clerkEnabled?: boolean;
}) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: 1,
            refetchOnWindowFocus: false,
          },
        },
      })
  );

  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider
        clerkEnabled={clerkEnabled}
        {...(initialSession ? { initialSession } : {})}
      >
        <BrowserRouter>
          <AppRoutes />
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}
