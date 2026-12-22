import fsSync from 'node:fs';
import type {
  WhisperRawSegment,
  WhisperRawWord,
} from '@retake/domain';
import { WHISPER_PROMPT_VERSION } from '@retake/domain';
import Groq from 'groq-sdk';
import {
  classifyProviderError,
  isConfiguredApiKey,
  ProviderCallError,
} from './provider-errors';

export interface TranscribeChunkInput {
  wavPath: string;
  signal?: AbortSignal;
}

export interface TranscribeChunkResult {
  language: string | null;
  segments: WhisperRawSegment[];
  words: WhisperRawWord[];
  modelId: string;
  promptVersion: string;
}

export interface AudioTranscriberProvider {
  readonly modelId: string;
  readonly promptVersion: string;
  transcribeChunk(input: TranscribeChunkInput): Promise<TranscribeChunkResult>;
}

interface VerboseWhisperApiResponse {
  text?: string;
  language?: string;
  segments?: Array<{
    start?: number;
    end?: number;
    text?: string;
    no_speech_prob?: number;
    avg_logprob?: number;
  }>;
  words?: Array<{
    word?: string;
    start?: number;
    end?: number;
  }>;
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ProviderCallError({
      code: 'RUN_CANCELLED',
      statusCode: 499,
      message: 'Speech transcription cancelled.',
      retryable: false,
    });
  }
}

export class GroqWhisperTranscriber implements AudioTranscriberProvider {
  public readonly modelId: string;
  public readonly promptVersion = WHISPER_PROMPT_VERSION;
  private readonly apiKey: string;
  private readonly timeoutMs: number;

  constructor(options: { apiKey: string; modelId?: string; timeoutMs?: number }) {
    this.apiKey = options.apiKey;
    this.modelId = options.modelId ?? 'whisper-large-v3';
    this.timeoutMs = options.timeoutMs ?? 60_000;
  }

  async transcribeChunk(input: TranscribeChunkInput): Promise<TranscribeChunkResult> {
    throwIfAborted(input.signal);

    if (!isConfiguredApiKey(this.apiKey, 'your_groq_api_key_here')) {
      throw new ProviderCallError({
        code: 'PROVIDER_NOT_CONFIGURED',
        statusCode: 503,
        message: 'GROQ_API_KEY is not configured. Add a valid key to run speech transcription.',
        retryable: false,
      });
    }

    const client = new Groq({
      apiKey: this.apiKey,
      maxRetries: 0,
    });

    try {
      const response = (await client.audio.transcriptions.create(
        {
          file: fsSync.createReadStream(input.wavPath),
          model: this.modelId,
          response_format: 'verbose_json',
          timestamp_granularities: ['segment', 'word'],
          temperature: 0,
        },
        {
          timeout: this.timeoutMs,
          ...(input.signal ? { signal: input.signal } : {}),
        }
      )) as unknown as VerboseWhisperApiResponse;

      if (!response || typeof response !== 'object') {
        throw new ProviderCallError({
          code: 'PROVIDER_INVALID_OUTPUT',
          statusCode: 422,
          message: 'Groq Whisper returned an unexpected response payload.',
          retryable: true,
        });
      }

      const rawSegments = Array.isArray(response.segments) ? response.segments : [];
      const segments: WhisperRawSegment[] = [];

      for (const seg of rawSegments) {
        if (typeof seg.start !== 'number' || typeof seg.end !== 'number' || typeof seg.text !== 'string') {
          continue;
        }
        segments.push({
          start: seg.start,
          end: seg.end,
          text: seg.text,
          no_speech_prob: typeof seg.no_speech_prob === 'number' ? seg.no_speech_prob : null,
          avg_logprob: typeof seg.avg_logprob === 'number' ? seg.avg_logprob : null,
        });
      }

      if (segments.length === 0 && typeof response.text === 'string' && response.text.trim()) {
        segments.push({
          start: 0,
          end: 0.5,
          text: response.text.trim(),
          no_speech_prob: null,
          avg_logprob: null,
        });
      }

      const rawWords = Array.isArray(response.words) ? response.words : [];
      const words: WhisperRawWord[] = [];
      for (const w of rawWords) {
        if (typeof w.word === 'string' && typeof w.start === 'number' && typeof w.end === 'number') {
          words.push({ word: w.word, start: w.start, end: w.end });
        }
      }

      return {
        language: typeof response.language === 'string' ? response.language : null,
        segments,
        words,
        modelId: this.modelId,
        promptVersion: this.promptVersion,
      };
    } catch (err) {
      if (err instanceof ProviderCallError && err.code === 'RUN_CANCELLED') {
        throw err;
      }
      throw classifyProviderError(err, {
        providerName: 'Groq Whisper',
        envVarName: 'GROQ_API_KEY',
        taskLabel: 'Speech transcription',
      });
    }
  }
}

export class FixtureAudioTranscriber implements AudioTranscriberProvider {
  public readonly modelId = 'fixture/whisper-large-v3';
  public readonly promptVersion = WHISPER_PROMPT_VERSION;

  async transcribeChunk(input: TranscribeChunkInput): Promise<TranscribeChunkResult> {
    throwIfAborted(input.signal);
    return {
      language: 'English',
      segments: [
        {
          start: 0.2,
          end: 1.4,
          text: 'Use code SAVE10 at checkout.',
          no_speech_prob: 0.02,
          avg_logprob: -0.15,
        },
      ],
      words: [
        { word: 'Use', start: 0.2, end: 0.45 },
        { word: 'code', start: 0.46, end: 0.7 },
        { word: 'SAVE10', start: 0.72, end: 1.05 },
      ],
      modelId: this.modelId,
      promptVersion: this.promptVersion,
    };
  }
}
