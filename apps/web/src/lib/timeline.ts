import type { RunReviewMarkerDto } from '@retake/contracts';

export function computeTimelinePercent(timeMs: number, durationMs: number): number | null {
  if (!Number.isFinite(timeMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }
  const clamped = Math.max(0, Math.min(timeMs, durationMs));
  return (100 * clamped) / durationMs;
}

export function msToVideoSeconds(timeMs: number, durationMs?: number): number {
  if (!Number.isFinite(timeMs) || timeMs <= 0) return 0;
  const sec = timeMs / 1000;
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
    return Math.min(sec, durationMs / 1000);
  }
  return sec;
}

export function formatClockMs(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs < 0) return '00:00';
  const totalSeconds = Math.floor(timeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function findActiveMarkersAtTime(
  markers: RunReviewMarkerDto[],
  currentTimeMs: number
): RunReviewMarkerDto[] {
  if (!Number.isFinite(currentTimeMs) || currentTimeMs < 0) return [];
  return markers.filter((m) => {
    const start = m.startMs;
    const end = Math.max(m.startMs + 500, m.endMs);
    return currentTimeMs >= start && currentTimeMs <= end;
  });
}
