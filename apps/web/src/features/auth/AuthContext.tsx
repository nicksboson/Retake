import { useAuth as useClerkAuth } from '@clerk/react';
import type { AuthSessionResponse } from '@retake/contracts';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { ApiClientError, apiClient, setApiCsrfToken, setApiTokenProvider } from '@/lib/api-client';

interface AuthState {
  status: 'loading' | 'authenticated' | 'unauthenticated' | 'error';
  session: AuthSessionResponse | null;
  clerkEnabled: boolean;
  errorMessage: string | null;
  retry: () => void;
}

const AuthContext = createContext<AuthState | null>(null);

function DevAuthProvider({
  children,
  initialSession,
}: {
  children: ReactNode;
  initialSession?: AuthSessionResponse;
}) {
  const [status, setStatus] = useState<AuthState['status']>(
    initialSession ? 'authenticated' : 'loading'
  );
  const [session, setSession] = useState<AuthSessionResponse | null>(initialSession ?? null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setApiTokenProvider(null);
    if (initialSession) {
      setApiCsrfToken(initialSession.csrfToken);
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setErrorMessage(null);

    async function bootstrapSession() {
      try {
        const current = await apiClient.getSession();
        if (!cancelled) {
          setSession(current);
          setStatus('authenticated');
        }
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          try {
            const devSession = await apiClient.createDevSession();
            if (!cancelled) {
              setSession(devSession);
              setStatus('authenticated');
            }
            return;
          } catch (devErr) {
            if (!cancelled) {
              setErrorMessage(
                devErr instanceof Error
                  ? devErr.message
                  : 'Unable to initialize workspace session.'
              );
              setStatus('error');
            }
            return;
          }
        }

        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to connect to the Retake workspace.'
          );
          setStatus('error');
        }
      }
    }

    void bootstrapSession();
    return () => {
      cancelled = true;
    };
  }, [attempt, initialSession]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  return (
    <AuthContext.Provider value={{ status, session, clerkEnabled: false, errorMessage, retry }}>
      {children}
    </AuthContext.Provider>
  );
}

function ClerkAuthProviderInner({ children }: { children: ReactNode }) {
  const { isLoaded, isSignedIn, userId, getToken } = useClerkAuth();
  const [status, setStatus] = useState<AuthState['status']>('loading');
  const [session, setSession] = useState<AuthSessionResponse | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!isLoaded) {
      setStatus('loading');
      return;
    }

    if (!isSignedIn || !userId) {
      setApiTokenProvider(null);
      setApiCsrfToken(null);
      setSession(null);
      setErrorMessage(null);
      setStatus('unauthenticated');
      return;
    }

    let cancelled = false;
    setStatus('loading');
    setErrorMessage(null);
    setApiTokenProvider(() => getToken());

    async function syncSession() {
      try {
        const current = await apiClient.getSession();
        if (!cancelled) {
          setSession(current);
          setStatus('authenticated');
        }
      } catch (err) {
        if (!cancelled) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Unable to initialize Clerk workspace session.'
          );
          setStatus('error');
        }
      }
    }

    void syncSession();
    return () => {
      cancelled = true;
    };
  }, [attempt, getToken, isLoaded, isSignedIn, userId]);

  const retry = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);

  return (
    <AuthContext.Provider value={{ status, session, clerkEnabled: true, errorMessage, retry }}>
      {children}
    </AuthContext.Provider>
  );
}

export function AuthProvider({
  children,
  initialSession,
  clerkEnabled = false,
}: {
  children: ReactNode;
  initialSession?: AuthSessionResponse;
  clerkEnabled?: boolean;
}) {
  if (initialSession || !clerkEnabled) {
    return (
      <DevAuthProvider {...(initialSession ? { initialSession } : {})}>
        {children}
      </DevAuthProvider>
    );
  }

  return <ClerkAuthProviderInner>{children}</ClerkAuthProviderInner>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
