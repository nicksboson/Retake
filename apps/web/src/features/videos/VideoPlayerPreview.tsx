import type { VideoVersionDto } from '@retake/contracts';
import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import { apiClient } from '@/lib/api-client';
import { formatDurationMs } from '@/lib/format';

export interface VideoSeekRequest {
  timeMs: number;
  seq: number;
}

export function VideoPlayerPreview({
  video,
  seekRequest,
}: {
  video: VideoVersionDto;
  seekRequest?: VideoSeekRequest | undefined;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingRestoreRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);

  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isRefreshingUrl, setIsRefreshingUrl] = useState(false);

  const fetchSignedUrl = useCallback(
    async (preservePosition: boolean) => {
      const el = videoRef.current;
      if (preservePosition && el) {
        pendingRestoreRef.current = {
          time: el.currentTime || 0,
          shouldPlay: !el.paused && !el.ended,
        };
      }

      setIsRefreshingUrl(true);
      setLoadError(null);
      try {
        const res = await apiClient.getVideoPlaybackUrl(video.id);
        setPlaybackUrl(res.playbackUrl);
        setExpiresAt(res.expiresAt);
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : 'Could not obtain signed playback link.'
        );
      } finally {
        setIsRefreshingUrl(false);
      }
    },
    [video.id]
  );

  useEffect(() => {
    void fetchSignedUrl(false);
  }, [fetchSignedUrl]);

  // Proactively renew expiring playback URLs while preserving playback position
  useEffect(() => {
    if (!expiresAt) return;
    const msUntilExpiry = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(msUntilExpiry)) return;

    const refreshDelay = Math.max(5_000, msUntilExpiry - 30_000);
    const timer = window.setTimeout(() => {
      void fetchSignedUrl(true);
    }, refreshDelay);

    return () => window.clearTimeout(timer);
  }, [expiresAt, fetchSignedUrl]);

  useEffect(() => {
    if (!seekRequest) return;
    const targetSec = Math.max(0, seekRequest.timeMs / 1000);
    const el = videoRef.current;
    if (!el) {
      pendingRestoreRef.current = { time: targetSec, shouldPlay: false };
      return;
    }

    const clampedSec =
      Number.isFinite(el.duration) && el.duration > 0
        ? Math.min(targetSec, Math.max(0, el.duration))
        : targetSec;
    pendingRestoreRef.current = { time: clampedSec, shouldPlay: false };
    try {
      el.currentTime = clampedSec;
    } catch {
      // Metadata not yet loaded; handleLoadedMetadata applies pending seek.
    }
    if (el.readyState >= 1) {
      pendingRestoreRef.current = null;
    }
  }, [seekRequest]);

  const handleLoadedMetadata = () => {
    const el = videoRef.current;
    const pending = pendingRestoreRef.current;
    if (!el || !pending) return;

    pendingRestoreRef.current = null;
    if (pending.time >= 0) {
      const clampedSec =
        Number.isFinite(el.duration) && el.duration > 0
          ? Math.min(pending.time, Math.max(0, el.duration))
          : pending.time;
      el.currentTime = clampedSec;
    }
    if (pending.shouldPlay) {
      void el.play().catch(() => undefined);
    }
  };

  const meta = video.metadata;
  const aspectRatioStyle = meta
    ? `${meta.displayWidth} / ${meta.displayHeight}`
    : undefined;

  return (
    <div className="space-y-3">
      {loadError ? (
        <Alert
          tone="error"
          title="Video playback link needs renewal"
          actions={
            <Button
              variant="secondary"
              onClick={() => void fetchSignedUrl(true)}
              disabled={isRefreshingUrl}
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              Renew playback link
            </Button>
          }
        >
          <p>{loadError}</p>
        </Alert>
      ) : null}

      <div className="flex items-center justify-center rounded-xl bg-[#0D0E12] p-2 sm:p-4 overflow-hidden border border-line-subtle">
        {playbackUrl ? (
          <video
            ref={videoRef}
            src={playbackUrl}
            controls
            playsInline
            preload="metadata"
            aria-label={`Creator cut version ${video.version}: ${video.originalFilename}`}
            onLoadedMetadata={handleLoadedMetadata}
            onError={() => {
              if (!isRefreshingUrl) {
                void fetchSignedUrl(true);
              }
            }}
            style={aspectRatioStyle ? { aspectRatio: aspectRatioStyle } : undefined}
            className="max-h-[65vh] w-auto max-w-full rounded-lg object-contain bg-black"
          />
        ) : (
          <div className="flex h-56 items-center justify-center text-[14px] text-white/70">
            Loading private video stream…
          </div>
        )}
      </div>

      {meta ? (
        <div className="flex flex-wrap items-center gap-2 text-[12px] text-secondary tabular-nums">
          <span className="rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5 font-medium text-ink">
            Duration {formatDurationMs(meta.durationMs)}
          </span>
          <span className="rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5">
            {meta.displayWidth} × {meta.displayHeight} ({meta.orientation})
          </span>
          <span className="rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5 uppercase">
            {meta.videoCodec}
          </span>
          <span className="rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5">
            {meta.hasAudio ? `Audio: ${meta.audioCodec?.toUpperCase() ?? 'AAC'}` : 'Silent video (no audio)'}
          </span>
          {meta.rotation !== 0 ? (
            <span className="rounded-md bg-subtle border border-line-subtle px-2.5 py-0.5">
              Rotated {meta.rotation}°
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
