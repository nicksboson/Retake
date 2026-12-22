import { ClerkProvider } from '@clerk/react';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { useDocumentDarkMode } from '@/lib/use-dark-mode';
import { App } from './app/App';
import './index.css';

const publishableKey = (import.meta.env['VITE_CLERK_PUBLISHABLE_KEY'] as string | undefined)?.trim();

function ThemedRoot() {
  const dark = useDocumentDarkMode();

  if (!publishableKey) {
    return <App clerkEnabled={false} />;
  }

  return (
    <ClerkProvider
      publishableKey={publishableKey}
      signInUrl="/sign-in"
      signUpUrl="/sign-up"
      afterSignOutUrl="/"
      appearance={{
        variables: dark
          ? {
              colorPrimary: '#f3f4f6',
              colorPrimaryForeground: '#0b0d11',
              colorBackground: '#101218',
              colorForeground: '#ffffff',
              colorMuted: '#161922',
              colorMutedForeground: 'rgba(255, 255, 255, 0.55)',
              colorInput: '#161922',
              colorInputForeground: '#ffffff',
              colorNeutral: '#f3f4f6',
              colorBorder: 'rgba(255, 255, 255, 0.14)',
              colorModalBackdrop: 'rgba(0, 0, 0, 0.72)',
            }
          : {
              colorPrimary: '#111318',
              colorPrimaryForeground: '#ffffff',
              colorBackground: '#ffffff',
              colorForeground: '#111318',
              colorMuted: '#f4f5f7',
              colorMutedForeground: '#5c6470',
              colorInput: '#ffffff',
              colorInputForeground: '#111318',
              colorNeutral: '#111318',
              colorBorder: 'rgba(17, 19, 24, 0.14)',
            },
      }}
    >
      <App clerkEnabled />
    </ClerkProvider>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemedRoot />
  </StrictMode>
);
