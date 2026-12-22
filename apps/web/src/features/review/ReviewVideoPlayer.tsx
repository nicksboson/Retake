import type {Note} from '@retake/contracts';
import {clock} from './feedback';
import type {
  RunReviewMarkerDto,
  RunReviewMarkerGroupDto,
  VideoVersionDto,
} from '@retake/contracts';
import {
  Maximize2,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert } from '@/components/ui/Alert';
import { Button } from '@/components/ui/Button';
import type { VideoSeekRequest } from '@/features/videos/VideoPlayerPreview';
import { apiClient } from '@/lib/api-client';
import { formatDurationMs } from '@/lib/format';
import {
  computeTimelinePercent,
  formatClockMs,
  msToVideoSeconds,
} from '@/lib/timeline';

const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;

function getVerdictDotClass(verdict: RunReviewMarkerDto['verdict']): string {
  switch (verdict) {
    case 'failed':
      return 'bg-[#D92D20] border-white ring-[#D92D20]/30';
    case 'uncertain':
      return 'bg-[#DC6803] border-white ring-[#DC6803]/30';
    case 'satisfied':
      return 'bg-[#1A7F37] border-white ring-[#1A7F37]/30';
    case 'not_applicable':
    default:
      return 'bg-[#667085] border-white ring-black/15';
  }
}

export interface ReviewVideoPlayerProps {
  video: VideoVersionDto;
  seekRequest?: VideoSeekRequest | undefined;
  reviewNotes?: Note[];
  markerGroups?: RunReviewMarkerGroupDto[] | undefined;
  selectedFindingId?: string | null | undefined;
  onSelectMarker?: ((marker: RunReviewMarkerDto) => void) | undefined;
  onTimeUpdateMs?: ((timeMs: number) => void) | undefined;
  onAddNote?: (() => void) | undefined;
}

export function ReviewVideoPlayer({
  video,
  seekRequest,
  markerGroups = [],
  reviewNotes = [],
  selectedFindingId,
  onSelectMarker,
  onTimeUpdateMs,
  onAddNote,
}: ReviewVideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const pendingRestoreRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);

  const [playbackUrl, setPlaybackUrl] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isRefreshingUrl, setIsRefreshingUrl] = useState(false);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [useNativeFallback, setUseNativeFallback] = useState(false);
  const [openGroupId, setOpenGroupId] = useState<string | null>(null);

  const meta = video.metadata;
  const knownDurationMs =
    meta?.durationMs && Number.isFinite(meta.durationMs) && meta.durationMs > 0
      ? meta.durationMs
      : 0;
  const [mediaDurationMs, setMediaDurationMs] = useState<number>(knownDurationMs);

  const effectiveDurationMs =
    mediaDurationMs > 0 && Number.isFinite(mediaDurationMs)
      ? mediaDurationMs
      : knownDurationMs;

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

  const applySeekMs = useCallback(
    (timeMs: number) => {
      const targetSec = msToVideoSeconds(timeMs, effectiveDurationMs || undefined);
      const clampedMs = Math.round(targetSec * 1000);
      setCurrentTimeMs(clampedMs);
      onTimeUpdateMs?.(clampedMs);

      const el = videoRef.current;
      if (!el) {
        pendingRestoreRef.current = { time: targetSec, shouldPlay: false };
        return;
      }

      pendingRestoreRef.current = { time: targetSec, shouldPlay: false };
      try {
        el.currentTime = targetSec;
      } catch {
        // Metadata not loaded yet; handleLoadedMetadata applies pending seek.
      }
      if (el.readyState >= 1) {
        pendingRestoreRef.current = null;
      }
    },
    [effectiveDurationMs, onTimeUpdateMs]
  );

  useEffect(() => {
    if (!seekRequest) return;
    applySeekMs(seekRequest.timeMs);
  }, [seekRequest, applySeekMs]);

  const handleLoadedMetadata = () => {
    const el = videoRef.current;
    if (!el) return;

    if (Number.isFinite(el.duration) && el.duration > 0) {
      setMediaDurationMs(Math.round(el.duration * 1000));
    }
    el.playbackRate = playbackRate;
    el.volume = volume;
    el.muted = isMuted;

    const pending = pendingRestoreRef.current;
    if (pending) {
      pendingRestoreRef.current = null;
      if (pending.time >= 0) {
        const clampedSec =
          Number.isFinite(el.duration) && el.duration > 0
            ? Math.min(pending.time, el.duration)
            : pending.time;
        el.currentTime = clampedSec;
        const ms = Math.round(clampedSec * 1000);
        setCurrentTimeMs(ms);
        onTimeUpdateMs?.(ms);
      }
      if (pending.shouldPlay) {
        void el.play().catch(() => undefined);
      }
    }
  };

  const handleTogglePlay = async () => {
    const el = videoRef.current;
    if (!el) return;
    try {
      if (el.paused || el.ended) {
        await el.play();
        setIsPlaying(true);
      } else {
        el.pause();
        setIsPlaying(false);
      }
    } catch {
      setUseNativeFallback(true);
    }
  };

  const handleToggleMute = () => {
    const el = videoRef.current;
    const nextMuted = !isMuted;
    setIsMuted(nextMuted);
    if (el) el.muted = nextMuted;
  };

  const handleVolumeChange = (nextVolume: number) => {
    const clamped = Math.max(0, Math.min(1, nextVolume));
    setVolume(clamped);
    setIsMuted(clamped === 0);
    const el = videoRef.current;
    if (el) {
      el.volume = clamped;
      el.muted = clamped === 0;
    }
  };

  const handleSpeedChange = (nextRate: number) => {
    setPlaybackRate(nextRate);
    const el = videoRef.current;
    if (el) el.playbackRate = nextRate;
  };

  const handleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen?.();
      } else if (containerRef.current?.requestFullscreen) {
        await containerRef.current.requestFullscreen();
      } else if (videoRef.current?.requestFullscreen) {
        await videoRef.current.requestFullscreen();
      }
    } catch {
      setUseNativeFallback(true);
    }
  };

  const progressPercent =
    effectiveDurationMs > 0
      ? (computeTimelinePercent(currentTimeMs, effectiveDurationMs) ?? 0)
      : 0;

  const aspectRatioStyle = meta ? `${meta.displayWidth} / ${meta.displayHeight}` : undefined;

  const openGroup = openGroupId
    ? (markerGroups.find((g) => g.id === openGroupId) ?? null)
    : null;

  return (
    <div ref={containerRef} className="space-y-3">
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

      <div className="w-full lg:min-h-[54vh] flex items-center justify-center rounded-xl bg-[#0D0E12] border border-line-subtle p-1.5 sm:p-3 overflow-hidden">
        {playbackUrl ? (
          <video
            data-review-player ref={videoRef}
            src={playbackUrl}
            controls={useNativeFallback}
            playsInline
            preload="metadata"
            aria-label={`Creator cut version ${video.version}: ${video.originalFilename}`}
            onLoadedMetadata={handleLoadedMetadata}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            onTimeUpdate={() => {
              const el = videoRef.current;
              if (!el) return;
              const ms = Math.max(0, Math.round((el.currentTime || 0) * 1000));
              setCurrentTimeMs(ms);
              onTimeUpdateMs?.(ms);
            }}
            onError={() => {
              if (!isRefreshingUrl) {
                void fetchSignedUrl(true);
              }
            }}
            style={aspectRatioStyle ? { aspectRatio: aspectRatioStyle } : undefined}
            className="max-h-[64vh] w-full rounded-lg object-contain bg-black cursor-pointer"
            onClick={() => {
              if (!useNativeFallback) void handleTogglePlay();
            }}
          />
        ) : (
          <div className="flex h-56 items-center justify-center text-[14px] text-white/70">
            Loading private video stream…
          </div>
        )}
      </div>

      {/* Custom Timeline & Markers */}
      <div className="space-y-2 studio-subtle rounded-xl p-3">
        {effectiveDurationMs>0&&reviewNotes.some(n=>n.startMs!==null&&!n.resolvedAt)&&<div aria-label="Note markers" className="relative h-6">
          {reviewNotes.map(n=>n.startMs===null||n.resolvedAt?null:<button key={n.id} type="button" title={n.body} aria-label={'Jump to note '+clock(n.startMs)+' '+n.body.slice(0,40)} onClick={()=>applySeekMs(n.startMs!)} style={{left:100*n.startMs/effectiveDurationMs+'%'}} className="absolute top-0 -translate-x-1/2 h-6 min-w-[22px] rounded-md rounded-bl-none bg-accent px-1 text-[11px] font-semibold text-[var(--accent-foreground)] shadow-sm focus:z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">{n.source==='ai'?'S':'N'}</button>)}
        </div>}
        <div className="relative pt-5 pb-1" aria-label="Review timeline">
          {/* Finding markers positioned at 100 * startMs / durationMs */}
          {effectiveDurationMs > 0 && markerGroups.length > 0 ? (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-5">
              {markerGroups.map((group) => {
                const isSelected = Boolean(
                  selectedFindingId && group.findingIds.includes(selectedFindingId)
                );
                const dotClass = getVerdictDotClass(group.highestVerdict);
                const single = group.markerCount === 1 ? group.markers[0]! : null;
                const label = single
                  ? `${single.requirementLabel} at ${formatDurationMs(single.startMs)} (${single.verdict})`
                  : `${group.markerCount} findings near ${formatDurationMs(group.startMs)}`;

                return (
                  <button
                    key={group.id}
                    type="button"
                    aria-label={label}
                    aria-expanded={group.markerCount > 1 ? openGroupId === group.id : undefined}
                    onClick={() => {
                      if (single) {
                        setOpenGroupId(null);
                        applySeekMs(single.startMs);
                        onSelectMarker?.(single);
                        return;
                      }
                      setOpenGroupId((prev) => (prev === group.id ? null : group.id));
                    }}
                    style={{ left: `${group.positionPercent}%` }}
                    className={`pointer-events-auto absolute top-0 -translate-x-1/2 flex h-5 min-w-[20px] items-center justify-center rounded-full border-2 px-1 text-[10px] font-bold text-white shadow-sm ring-2 transition-transform focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${dotClass} ${
                      isSelected ? 'scale-125 z-20' : 'hover:scale-110 z-10'
                    }`}
                  >
                    {group.markerCount > 1 ? group.markerCount : ''}
                  </button>
                );
              })}
            </div>
          ) : null}

          <input
            type="range"
            min={0}
            max={Math.max(effectiveDurationMs, 1000)}
            step={100}
            value={Math.min(currentTimeMs, Math.max(effectiveDurationMs, 1000))}
            aria-label="Seek video timeline"
            disabled={effectiveDurationMs <= 0}
            onChange={(e) => applySeekMs(Number(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === 'ArrowLeft') {
                e.preventDefault();
                applySeekMs(Math.max(0, currentTimeMs - 2000));
              } else if (e.key === 'ArrowRight') {
                e.preventDefault();
                applySeekMs(Math.min(effectiveDurationMs, currentTimeMs + 2000));
              } else if (e.key === 'Home') {
                e.preventDefault();
                applySeekMs(0);
              } else if (e.key === 'End') {
                e.preventDefault();
                applySeekMs(effectiveDurationMs);
              }
            }}
            style={{
              background: `linear-gradient(to right, var(--accent) ${progressPercent}%, var(--border-subtle) ${progressPercent}%)`,
            }}
            className="h-2 w-full cursor-pointer appearance-none rounded-lg accent-[var(--accent)] disabled:opacity-50"
          />
        </div>

        {/* Grouped crowded marker picker */}
        {openGroup ? (
          <div
            role="region"
            aria-label={`Findings grouped near ${formatDurationMs(openGroup.startMs)}`}
            className="studio-surface rounded-xl p-2.5 space-y-1.5"
          >
            <div className="flex items-center justify-between text-[12px] text-secondary">
              <span>
                {openGroup.markerCount} markers near {formatDurationMs(openGroup.startMs)}
              </span>
              <button
                type="button"
                onClick={() => setOpenGroupId(null)}
                aria-label="Close"
                title="Close"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-secondary hover:bg-subtle hover:text-ink transition-colors"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
            <div className="space-y-1">
              {openGroup.markers.map((marker) => (
                <button
                  key={marker.id}
                  type="button"
                  onClick={() => {
                    applySeekMs(marker.startMs);
                    onSelectMarker?.(marker);
                    setOpenGroupId(null);
                  }}
                  className="flex w-full min-h-[40px] items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[13px] hover:bg-subtle transition-colors"
                >
                  <span className="truncate font-medium text-ink">
                    {marker.requirementLabel}
                  </span>
                  <span className="shrink-0 text-[12px] text-muted tabular-nums">
                    {formatDurationMs(marker.startMs)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}

        {/* Transport Controls */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              aria-label={isPlaying ? 'Pause video' : 'Play video'}
              onClick={() => void handleTogglePlay()}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] border border-line-subtle bg-surface text-ink hover:bg-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {isPlaying ? (
                <Pause className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Play className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <span className="px-1.5 text-[12px] font-medium text-ink tabular-nums">
              {formatClockMs(currentTimeMs)} / {formatClockMs(effectiveDurationMs)}
            </span>

            <button
              type="button"
              aria-label={isMuted ? 'Unmute video' : 'Mute video'}
              onClick={handleToggleMute}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] border border-line-subtle bg-surface text-ink hover:bg-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {isMuted ? (
                <VolumeX className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Volume2 className="h-4 w-4" aria-hidden="true" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={isMuted ? 0 : volume}
              aria-label="Volume"
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              className="hidden sm:block w-16 cursor-pointer accent-[var(--accent)]"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <select
              aria-label="Playback speed"
              value={playbackRate}
              onChange={(e) => handleSpeedChange(Number(e.target.value))}
              className="min-h-[44px] rounded-[10px] border border-line-subtle bg-surface px-2.5 text-[12px] font-medium text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              {SPEED_OPTIONS.map((speed) => (
                <option key={speed} value={speed}>
                  {speed}×
                </option>
              ))}
            </select>

            <button
              type="button"
              aria-label="Toggle fullscreen"
              onClick={() => void handleFullscreen()}
              className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-[10px] border border-line-subtle bg-surface text-ink hover:bg-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={() => setUseNativeFallback((prev) => !prev)}
              className="inline-flex min-h-[44px] items-center rounded-[10px] border border-line-subtle bg-surface px-2.5 text-[11px] font-medium text-secondary hover:text-ink transition-colors"
            >
              {useNativeFallback ? 'Hide native' : 'Native controls'}
            </button>

            {onAddNote ? (
              <button
                type="button"
                onClick={onAddNote}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-[10px] bg-[var(--accent)] px-3.5 text-[13px] font-medium text-[var(--accent-foreground)] shadow-sm hover:bg-[var(--accent-hover)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
              >
                <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                Add note
                <kbd className="hidden sm:inline rounded bg-white/20 px-1.5 py-0.5 text-[11px]">
                  N
                </kbd>
              </button>
            ) : null}
          </div>
        </div>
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
            {meta.hasAudio
              ? `Audio: ${meta.audioCodec?.toUpperCase() ?? 'AAC'}`
              : 'Silent video (no audio)'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
