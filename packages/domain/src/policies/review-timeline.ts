import type {
  FindingDto,
  FindingVerdict,
  RunReviewMarkerDto,
  RunReviewMarkerGroupDto,
} from '@retake/contracts';

/**
 * Pure Stage 7 timeline math helpers.
 * Safe against zero, negative, NaN, or missing duration.
 */
export function computeMarkerPercent(startMs: number, durationMs: number): number | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }
  const clamped = Math.max(0, Math.min(startMs, durationMs));
  return (100 * clamped) / durationMs;
}

export function msToPlaybackSeconds(startMs: number, durationMs?: number): number {
  if (!Number.isFinite(startMs) || startMs <= 0) return 0;
  const sec = startMs / 1000;
  if (durationMs !== undefined && Number.isFinite(durationMs) && durationMs > 0) {
    return Math.min(sec, durationMs / 1000);
  }
  return sec;
}

export function formatPlaybackClock(timeMs: number): string {
  if (!Number.isFinite(timeMs) || timeMs < 0) return '00:00';
  const totalSeconds = Math.floor(timeMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

export function getMarkerSeverityRank(verdict: FindingVerdict): number {
  switch (verdict) {
    case 'failed':
      return 3;
    case 'uncertain':
      return 2;
    case 'satisfied':
      return 1;
    case 'not_applicable':
    default:
      return 0;
  }
}

export function buildReviewMarkersFromFindings(params: {
  findings: FindingDto[];
  durationMs: number;
}): {
  markers: RunReviewMarkerDto[];
  markerGroups: RunReviewMarkerGroupDto[];
  wholeVideoFindingIds: string[];
} {
  const { findings, durationMs } = params;
  const markers: RunReviewMarkerDto[] = [];
  const wholeVideoFindingIds: string[] = [];

  for (const finding of findings) {
    const timedRefs = finding.evidenceRefs.filter(
      (ref) => ref.startMs !== null && Number.isFinite(ref.startMs) && ref.startMs >= 0
    );

    if (timedRefs.length === 0) {
      wholeVideoFindingIds.push(finding.id);
      continue;
    }

    timedRefs.forEach((ref, idx) => {
      const startMs = Math.max(0, ref.startMs as number);
      const endMs =
        ref.endMs !== null && Number.isFinite(ref.endMs) && ref.endMs >= startMs
          ? ref.endMs
          : startMs;
      const positionPercent = computeMarkerPercent(startMs, durationMs);
      if (positionPercent === null) {
        return;
      }

      markers.push({
        id: `mkr_${finding.id}_${ref.evidenceId}_${idx}`,
        findingId: finding.id,
        requirementId: finding.requirementId,
        requirementLabel: finding.requirementLabel,
        requirementPriority: finding.requirementPriority,
        evidenceId: ref.evidenceId,
        source: ref.source,
        startMs,
        endMs,
        positionPercent,
        verdict: finding.effectiveVerdict,
      });
    });
  }

  // Sort chronologically by startMs, then priority/severity desc
  markers.sort(
    (a, b) =>
      a.startMs - b.startMs ||
      getMarkerSeverityRank(b.verdict) - getMarkerSeverityRank(a.verdict) ||
      a.id.localeCompare(b.id)
  );

  // Group crowded markers within 2.5% of the timeline width
  const CROWD_THRESHOLD_PERCENT = 2.5;
  const markerGroups: RunReviewMarkerGroupDto[] = [];

  for (const marker of markers) {
    const last = markerGroups[markerGroups.length - 1];
    if (
      last &&
      Math.abs(marker.positionPercent - last.positionPercent) <= CROWD_THRESHOLD_PERCENT
    ) {
      last.markers.push(marker);
      last.markerCount = last.markers.length;
      last.endMs = Math.max(last.endMs, marker.endMs);
      if (!last.findingIds.includes(marker.findingId)) {
        last.findingIds.push(marker.findingId);
      }
      if (getMarkerSeverityRank(marker.verdict) > getMarkerSeverityRank(last.highestVerdict)) {
        last.highestVerdict = marker.verdict;
      }
      continue;
    }

    markerGroups.push({
      id: `grp_${marker.id}`,
      positionPercent: marker.positionPercent,
      startMs: marker.startMs,
      endMs: marker.endMs,
      highestVerdict: marker.verdict,
      markerCount: 1,
      findingIds: [marker.findingId],
      markers: [marker],
    });
  }

  return { markers, markerGroups, wholeVideoFindingIds };
}
