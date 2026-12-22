import { useEffect, useState } from 'react';

export const THEME_STORAGE_KEY = 'retake-theme';

/**
 * Tracks whether dark mode is active on the document root, defaulting to dark.
 */
export function useDocumentDarkMode(): boolean {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === 'light') return false;
      if (stored === 'dark') return true;
      return true;
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const sync = () => {
      try {
        const hasClass = document.documentElement.classList.contains('dark');
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        const next = stored === 'light' ? false : hasClass || stored !== 'light';
        setDark((prev) => (prev === next ? prev : next));
      } catch {
        const next = document.documentElement.classList.contains('dark');
        setDark((prev) => (prev === next ? prev : next));
      }
    };

    const observer = new MutationObserver(() => {
      const next = document.documentElement.classList.contains('dark');
      setDark((prev) => (prev === next ? prev : next));
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    sync();
    return () => observer.disconnect();
  }, []);

  return dark;
}
