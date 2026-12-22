import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AppError,
  rebaseAndDeduplicateWhisperChunks,
  validateAndNormalizeGeminiAnalysis,
} from '@retake/domain';
import {
  computeWavSilenceMetrics,
  extractMonoWavFromMp4,
  inspectAudioStreamForMp4,
  splitWavIntoOverlappingChunks,
} from '@retake/worker/media/ffmpeg-audio';
import { ProviderCallError } from '@retake/worker/providers/provider-errors';
import { computeBackoffWithJitterMs } from '@retake/worker/worker';
import {
  generateDelayedAudioMp4Buffer,
  generateDigitalSilenceAudioMp4Buffer,
  generateMp4Buffer,
} from '../fixtures/media/build-media-fixtures';

describe('Stage 4 evidence validation, timestamp sync & FFmpeg audio pipeline', () => {
  it('validates and normalizes Gemini structured observations into integer milliseconds', () => {
    const normalized = validateAndNormalizeGeminiAnalysis(
      {
        summary: 'Bottle shown early, SAVE20 overlay displayed, SAVE10 spoken.',
        observations: [
          {
            modality: 'audio',
            startSec: 14.5,
            endSec: 15.6,
            content: 'Spoken promo code SAVE10',
            verbatimText: 'SAVE10',
            uncertainty: null,
          },
          {
            modality: 'visual',
            startSec: 1.2,
            endSec: 3.2,
            content: 'Minto bottle visible in frame',
            verbatimText: null,
            uncertainty: null,
          },
          {
            modality: 'ocr',
            startSec: 14.0,
            endSec: 17.2,
            content: 'Overlay text reads SAVE20',
            verbatimText: 'SAVE20',
            uncertainty: 'Small corner text brief flash',
          },
        ],
        coverageLimitations: ['Brief flash at 14.0s'],
        undetectedCues: ['Closing line "Shop today" not detected'],
      },
      30_000
    );

    expect(normalized.observations).toHaveLength(3);
    // Chronological order preserved
    expect(normalized.observations[0]?.source).toBe('gemini_visual');
    expect(normalized.observations[0]?.startMs).toBe(1200);
    expect(normalized.observations[0]?.endMs).toBe(3200);
    expect(normalized.observations[1]?.source).toBe('gemini_ocr');
    expect(normalized.observations[1]?.verbatimText).toBe('SAVE20');
    expect(normalized.observations[2]?.source).toBe('gemini_audio');
    expect(normalized.observations[2]?.startMs).toBe(14500);
  });

  it('rejects negative, reversed, wildly out-of-bounds, and HTML-unsafe Gemini observations', () => {
    expect(() =>
      validateAndNormalizeGeminiAnalysis(
        {
          summary: 'Bad negative timing',
          observations: [
            {
              modality: 'visual',
              startSec: -1.5,
              endSec: 2,
              content: 'Invalid negative start',
              verbatimText: null,
              uncertainty: null,
            },
          ],
          coverageLimitations: [],
          undetectedCues: [],
        },
        10_000
      )
    ).toThrow(AppError);

    expect(() =>
      validateAndNormalizeGeminiAnalysis(
        {
          summary: 'Reversed interval',
          observations: [
            {
              modality: 'visual',
              startSec: 5,
              endSec: 2,
              content: 'End before start',
              verbatimText: null,
              uncertainty: null,
            },
          ],
          coverageLimitations: [],
          undetectedCues: [],
        },
        10_000
      )
    ).toThrow(expect.objectContaining({ code: 'PROVIDER_INVALID_OUTPUT' }));

    expect(() =>
      validateAndNormalizeGeminiAnalysis(
        {
          summary: 'Out of bounds',
          observations: [
            {
              modality: 'visual',
              startSec: 25,
              endSec: 28,
              content: 'Beyond 10s duration',
              verbatimText: null,
              uncertainty: null,
            },
          ],
          coverageLimitations: [],
          undetectedCues: [],
        },
        10_000
      )
    ).toThrow(expect.objectContaining({ code: 'PROVIDER_INVALID_OUTPUT' }));

    expect(() =>
      validateAndNormalizeGeminiAnalysis(
        {
          summary: 'Clean summary',
          observations: [
            {
              modality: 'ocr',
              startSec: 1,
              endSec: 2,
              content: '<script>alert(1)</script>',
              verbatimText: null,
              uncertainty: null,
            },
          ],
          coverageLimitations: [],
          undetectedCues: [],
        },
        10_000
      )
    ).toThrow(expect.objectContaining({ code: 'PROVIDER_INVALID_OUTPUT' }));
  });

  it('rebases Whisper segments with stream offset and deduplicates overlapping split boundaries', () => {
    const res = rebaseAndDeduplicateWhisperChunks([
      {
        chunkOffsetMs: 0,
        streamOffsetMs: 2000,
        durationMs: 30_000,
        language: 'English',
        segments: [
          { start: 0.5, end: 2.0, text: 'Use promo code', no_speech_prob: 0.02, avg_logprob: -0.1 },
          { start: 2.1, end: 3.4, text: 'SAVE10 at checkout', no_speech_prob: 0.01, avg_logprob: -0.1 },
        ],
        words: [
          { word: 'Use', start: 0.5, end: 0.8 },
          { word: 'SAVE10', start: 2.1, end: 2.6 },
        ],
      },
      {
        chunkOffsetMs: 2000,
        streamOffsetMs: 2000,
        durationMs: 30_000,
        language: 'English',
        segments: [
          // Repeats trailing segment inside overlap window [4100..5400]
          { start: 0.1, end: 1.4, text: 'SAVE10 at checkout.', no_speech_prob: 0.01, avg_logprob: -0.1 },
          { start: 1.5, end: 3.0, text: 'Hurry today.', no_speech_prob: 0.02, avg_logprob: -0.15 },
        ],
        words: [
          { word: 'SAVE10', start: 0.1, end: 0.6 },
          { word: 'today', start: 2.4, end: 2.9 },
        ],
      },
    ]);

    expect(res.audioOutcome).toBe('transcribed');
    expect(res.segments).toHaveLength(3);
    expect(res.segments[0]?.startMs).toBe(2500);
    expect(res.segments[1]?.content).toContain('SAVE10');
    expect(res.segments[1]?.words.filter((w) => w.word === 'SAVE10')).toHaveLength(1);
    expect(res.segments[2]?.content).toBe('Hurry today.');
    expect(res.segments[2]?.startMs).toBe(5500);
  });

  it('classifies Whisper pure punctuation with high no_speech_prob as silent_audio', () => {
    const res = rebaseAndDeduplicateWhisperChunks([
      {
        chunkOffsetMs: 0,
        streamOffsetMs: 0,
        durationMs: 3000,
        language: 'English',
        segments: [
          { start: 0, end: 2, text: ' .', no_speech_prob: 0.99, avg_logprob: -0.7 },
        ],
        words: [],
      },
    ]);

    expect(res.audioOutcome).toBe('silent_audio');
    expect(res.segments).toHaveLength(0);
  });

  it('honors Retry-After backoff with jitter for throttled Stage 4 providers', () => {
    const err = new ProviderCallError({
      code: 'PROVIDER_RATE_LIMITED',
      statusCode: 429,
      message: 'Rate limited',
      retryable: true,
      retryAfterMs: 4000,
    });
    const delayMs = computeBackoffWithJitterMs(1, err);
    expect(delayMs).toBeGreaterThanOrEqual(4000);
    expect(delayMs).toBeLessThan(4600);
  });

  it('runs real FFmpeg/FFprobe for silent, no-audio, delayed-audio offset alignment, and WAV chunk splits', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'retake-stage4-ffmpeg-unit-'));
    try {
      // 1. Video with no audio track
      const noAudioMp4 = await generateMp4Buffer({
        width: 320,
        height: 240,
        durationSec: 1,
        includeAudio: false,
      });
      const noAudioPath = path.join(dir, 'no-audio.mp4');
      await fs.writeFile(noAudioPath, noAudioMp4);
      const noAudioInspection = await inspectAudioStreamForMp4({ filePath: noAudioPath });
      expect(noAudioInspection.hasAudio).toBe(false);
      expect(noAudioInspection.audioStreamIndex).toBeNull();

      // 2. Video with digital silence audio track
      const silentAudioMp4 = await generateDigitalSilenceAudioMp4Buffer({
        width: 320,
        height: 240,
        durationSec: 1,
      });
      const silentAudioPath = path.join(dir, 'silent-audio.mp4');
      await fs.writeFile(silentAudioPath, silentAudioMp4);
      const silentInspection = await inspectAudioStreamForMp4({ filePath: silentAudioPath });
      expect(silentInspection.hasAudio).toBe(true);
      const silentWavPath = path.join(dir, 'silent.wav');
      await extractMonoWavFromMp4({
        inputPath: silentAudioPath,
        outputPath: silentWavPath,
        audioStreamIndex: silentInspection.audioStreamIndex!,
      });
      const silenceMetrics = await computeWavSilenceMetrics(silentWavPath);
      expect(silenceMetrics.isDigitalSilence).toBe(true);

      // 3. Delayed audio sync fixture (~2.0s delay) + audible WAV extraction + chunk split
      const delayedMp4 = await generateDelayedAudioMp4Buffer({
        width: 320,
        height: 240,
        videoDurationSec: 5,
        audioDelaySec: 2.0,
        audioDurationSec: 3,
      });
      const delayedPath = path.join(dir, 'delayed.mp4');
      await fs.writeFile(delayedPath, delayedMp4);
      const delayedInspection = await inspectAudioStreamForMp4({ filePath: delayedPath });
      expect(delayedInspection.hasAudio).toBe(true);
      expect(delayedInspection.audioOffsetMs).toBeGreaterThanOrEqual(1800);
      expect(delayedInspection.audioOffsetMs).toBeLessThanOrEqual(2200);

      const delayedWavPath = path.join(dir, 'delayed.wav');
      await extractMonoWavFromMp4({
        inputPath: delayedPath,
        outputPath: delayedWavPath,
        audioStreamIndex: delayedInspection.audioStreamIndex!,
      });
      const audibleMetrics = await computeWavSilenceMetrics(delayedWavPath);
      expect(audibleMetrics.isDigitalSilence).toBe(false);

      // Split 3s WAV (~96 KB) into overlapping 2s chunks with low byte threshold
      const chunks = await splitWavIntoOverlappingChunks({
        wavPath: delayedWavPath,
        outputDir: dir,
        maxChunkBytes: 50_000,
        chunkDurationSec: 2,
        overlapSec: 0.5,
      });
      expect(chunks.length).toBeGreaterThanOrEqual(2);
      expect(chunks[0]?.chunkOffsetMs).toBe(0);
      expect(chunks[1]?.chunkOffsetMs).toBe(1500);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
