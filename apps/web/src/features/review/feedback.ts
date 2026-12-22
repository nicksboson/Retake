import { useEffect } from 'react';
import { apiFetch } from '@/lib/api-client';
import { formatClockMs } from '@/lib/timeline';
export const clock = (t: number) => formatClockMs(t) + '.' + String(t % 1000).padStart(3, '0');
export const send = <T>(path: string, body: unknown, method = 'POST') =>
  apiFetch<T>('/api/v1/' + path, { method, body: JSON.stringify(body) });
export function useGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    function leave(e: BeforeUnloadEvent) {
      e.preventDefault();
      e.returnValue = true;
    }
    function click(e: MouseEvent) {
      if ((e.target as HTMLElement).closest('a') && !confirm('Discard unsaved changes?')) {
        e.preventDefault();
        e.stopPropagation();
      }
    }
    window.addEventListener('beforeunload', leave);
    document.addEventListener('click', click, true);
    return () => {
      window.removeEventListener('beforeunload', leave);
      document.removeEventListener('click', click, true);
    };
  }, [active]);
}
