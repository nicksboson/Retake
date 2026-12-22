import { GoogleGenAI } from '@google/genai';
import {
  GEMINI_VIDEO_ANALYSIS_JSON_SCHEMA,
  type RequirementDto,
} from '@retake/contracts';
import {
  AppError,
  buildGeminiVideoPrompt,
  salvageValidGeminiObservationsWithWarning,
  validateAndNormalizeGeminiAnalysis,
  VIDEO_OBSERVATION_PROMPT_VERSION,
  type ValidatedGeminiAnalysis,
} from '@retake/domain';
import {
  classifyProviderError,
  isConfiguredApiKey,
  ProviderCallError,
} from './provider-errors';

export interface AnalyzeVideoProviderInput {
  localVideoPath: string;
  displayName: string;
  durationMs: number;
  campaignTitle: string;
  brandName: string | null;
  requirements: Array<Pick<RequirementDto, 'id' | 'label' | 'rule' | 'category' | 'modality'>>;
  signal?: AbortSignal;
  onRemoteUploadRegistered?: (resourceName: string) => Promise<void>;
  onRemoteUploadCleared?: (resourceName: string) => Promise<void>;
}

export interface AnalyzeVideoProviderResult {
  analysis: ValidatedGeminiAnalysis;
  incompleteWarnings?: string[];
  modelId: string;
  promptVersion: string;
}

export interface VideoAnalyzerProvider {
  readonly modelId: string;
  readonly promptVersion: string;
  analyzeVideo(input: AnalyzeVideoProviderInput): Promise<AnalyzeVideoProviderResult>;
  deleteRemoteResource?(resourceName: string): Promise<void>;
}

function throwIfAborted(signal?: AbortSignal, timeoutSignal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new ProviderCallError({
      code: 'RUN_CANCELLED',
      statusCode: 499,
      message: 'Video analysis cancelled.',
      retryable: false,
    });
  }
  if (timeoutSignal?.aborted) {
    throw new ProviderCallError({
      code: 'PROVIDER_TIMEOUT',
      statusCode: 504,
      message: 'Video analysis timed out while waiting for Gemini.',
      retryable: true,
    });
  }
}

function linkAbortSignals(
  externalSignal: AbortSignal | undefined,
  timeoutSignal: AbortSignal
): { signal: AbortSignal; cleanup: () => void } {
  const combined = new AbortController();
  const onExternalAbort = () => combined.abort(externalSignal?.reason);
  const onTimeoutAbort = () => combined.abort(timeoutSignal.reason);

  if (externalSignal?.aborted) {
    combined.abort(externalSignal.reason);
  } else if (timeoutSignal.aborted) {
    combined.abort(timeoutSignal.reason);
  } else {
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });
    timeoutSignal.addEventListener('abort', onTimeoutAbort, { once: true });
  }

  return {
    signal: combined.signal,
    cleanup: () => {
      externalSignal?.removeEventListener('abort', onExternalAbort);
      timeoutSignal.removeEventListener('abort', onTimeoutAbort);
    },
  };
}

function stripMarkdownJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*\r?\n?([\s\S]*?)\r?\n?```\s*$/i.exec(trimmed);
  return fenced?.[1]?.trim() ?? trimmed;
}

export class GeminiVideoAnalyzer implements VideoAnalyzerProvider {
  public readonly modelId: string;
  public readonly promptVersion = VIDEO_OBSERVATION_PROMPT_VERSION;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly filePollIntervalMs: number;
  private readonly fileReadyTimeoutMs: number;
  private readonly clientFactory:
    | ((apiKey: string, timeoutMs: number) => GoogleGenAI)
    | undefined;

  constructor(options: {
    apiKey: string;
    modelId?: string;
    timeoutMs?: number;
    filePollIntervalMs?: number;
    fileReadyTimeoutMs?: number;
    clientFactory?: (apiKey: string, timeoutMs: number) => GoogleGenAI;
  }) {
    this.apiKey = options.apiKey;
    this.modelId = options.modelId ?? 'gemini-helium';
    this.timeoutMs = options.timeoutMs ?? 120_000;
    this.filePollIntervalMs = options.filePollIntervalMs ?? 2_000;
    this.fileReadyTimeoutMs = options.fileReadyTimeoutMs ?? 120_000;
    this.clientFactory = options.clientFactory;
  }

  private createClient(): GoogleGenAI {
    if (!isConfiguredApiKey(this.apiKey, 'your_gemini_api_key_here')) {
      throw new ProviderCallError({
        code: 'PROVIDER_NOT_CONFIGURED',
        statusCode: 503,
        message: 'GEMINI_API_KEY is not configured. Add a valid key to run video analysis.',
        retryable: false,
      });
    }
    if (this.clientFactory) {
      return this.clientFactory(this.apiKey, this.timeoutMs);
    }
    return new GoogleGenAI({
      apiKey: this.apiKey,
      httpOptions: { timeout: this.timeoutMs },
    });
  }

  async deleteRemoteResource(resourceName: string): Promise<void> {
    if (!resourceName || !isConfiguredApiKey(this.apiKey, 'your_gemini_api_key_here')) {
      return;
    }
    const client = new GoogleGenAI({ apiKey: this.apiKey, httpOptions: { timeout: 15_000 } });
    await client.files.delete({ name: resourceName }).catch(() => undefined);
  }

  async analyzeVideo(input: AnalyzeVideoProviderInput): Promise<AnalyzeVideoProviderResult> {
    throwIfAborted(input.signal);
    const client = this.createClient();

    let remoteFileName: string | null = null;
    const timeoutController = new AbortController();
    let requestTimeout: ReturnType<typeof setTimeout> | undefined;
    const linked = linkAbortSignals(input.signal, timeoutController.signal);

    try {
      const uploadTimeout = setTimeout(() => timeoutController.abort(), this.fileReadyTimeoutMs);
      let uploaded: Awaited<ReturnType<typeof client.files.upload>>;
      try {
        uploaded = await client.files.upload({
          file: input.localVideoPath,
          config: {
            mimeType: 'video/mp4',
            displayName: input.displayName,
            abortSignal: linked.signal,
          },
        });
      } finally {
        clearTimeout(uploadTimeout);
      }

      remoteFileName = uploaded.name ?? null;
      if (remoteFileName && input.onRemoteUploadRegistered) {
        await input.onRemoteUploadRegistered(remoteFileName);
      }

      if (!uploaded.name) {
        throw new ProviderCallError({
          code: 'PROVIDER_INVALID_OUTPUT',
          statusCode: 502,
          message: 'Gemini Files API did not return a file name for the uploaded video.',
          retryable: true,
        });
      }

      let currentFile = uploaded;
      const pollDeadline = Date.now() + this.fileReadyTimeoutMs;
      while (currentFile.state === 'PROCESSING') {
        throwIfAborted(input.signal, timeoutController.signal);
        if (Date.now() >= pollDeadline) {
          throw new ProviderCallError({
            code: 'PROVIDER_TIMEOUT',
            statusCode: 504,
            message: 'Timed out waiting for Gemini to process the uploaded video file.',
            retryable: true,
          });
        }
        await new Promise((resolve) => setTimeout(resolve, this.filePollIntervalMs));
        throwIfAborted(input.signal, timeoutController.signal);
        currentFile = await client.files.get({
          name: uploaded.name,
          config: { abortSignal: linked.signal },
        });
      }

      if (currentFile.state === 'FAILED') {
        throw new ProviderCallError({
          code: 'MEDIA_PROCESSING_FAILED',
          statusCode: 422,
          message: 'Gemini could not decode the uploaded video file.',
          retryable: false,
        });
      }

      if (!currentFile.uri) {
        throw new ProviderCallError({
          code: 'PROVIDER_INVALID_OUTPUT',
          statusCode: 502,
          message: 'Gemini Files API did not return a usable file URI.',
          retryable: true,
        });
      }

      throwIfAborted(input.signal, timeoutController.signal);

      const prompt = buildGeminiVideoPrompt({
        campaignTitle: input.campaignTitle,
        brandName: input.brandName,
        durationMs: input.durationMs,
        requirements: input.requirements,
      });

      const requestObservationJson = async (correctionNote?: string): Promise<unknown> => {
        if (requestTimeout !== undefined) {
          clearTimeout(requestTimeout);
        }
        requestTimeout = setTimeout(() => timeoutController.abort(), this.timeoutMs);

        const userText = correctionNote
          ? `${prompt.userPrompt}\n\nCorrection required:\n${correctionNote}`
          : prompt.userPrompt;

        const interaction = await client.interactions.create(
          {
            model: this.modelId,
            system_instruction: prompt.systemInstruction,
            input: [
              {
                type: 'video',
                uri: currentFile.uri!,
                mime_type: currentFile.mimeType ?? 'video/mp4',
              },
              {
                type: 'text',
                text: userText,
              },
            ],
            generation_config: {
              thinking_level: 'low',
            },
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: GEMINI_VIDEO_ANALYSIS_JSON_SCHEMA,
            },
            store: false,
          },
          {
            timeout: this.timeoutMs,
            signal: linked.signal,
          }
        );

        throwIfAborted(input.signal, timeoutController.signal);

        if (interaction.status === 'failed' || interaction.status === 'cancelled') {
          throw new ProviderCallError({
            code: 'PROVIDER_INVALID_OUTPUT',
            statusCode: 502,
            message: `Gemini video interaction ended in state "${interaction.status}".`,
            retryable: true,
          });
        }

        const rawText = interaction.output_text;
        if (!rawText) {
          throw new ProviderCallError({
            code: 'PROVIDER_INVALID_OUTPUT',
            statusCode: 422,
            message: 'Gemini returned an empty response for video observations.',
            retryable: true,
          });
        }

        try {
          return JSON.parse(stripMarkdownJsonFence(rawText));
        } catch (err) {
          throw new ProviderCallError({
            code: 'PROVIDER_INVALID_OUTPUT',
            statusCode: 422,
            message: 'Gemini returned malformed JSON for video observations.',
            retryable: true,
            cause: err,
          });
        }
      };

      const parsedJson = await requestObservationJson();
      try {
        const normalized = validateAndNormalizeGeminiAnalysis(parsedJson, input.durationMs);
        return {
          analysis: normalized,
          incompleteWarnings: [],
          modelId: this.modelId,
          promptVersion: this.promptVersion,
        };
      } catch (validationErr) {
        const isTimingValidationErr =
          validationErr instanceof AppError &&
          validationErr.code === 'PROVIDER_INVALID_OUTPUT' &&
          /timestamp|interval|startSec|endSec|duration/i.test(validationErr.message);

        if (!isTimingValidationErr) {
          throw validationErr;
        }

        // Re-request invalid timestamped items once; if still flawed, salvage valid items with warning.
        const maxDurationSec = (input.durationMs / 1000).toFixed(3);
        const retryJson = await requestObservationJson(
          `Your previous output had invalid timing (${validationErr.message}). Ensure every startSec and endSec satisfies 0 <= startSec <= endSec <= ${maxDurationSec}, or set both to null.`
        );
        const salvaged = salvageValidGeminiObservationsWithWarning(retryJson, input.durationMs);
        return {
          analysis: salvaged.analysis,
          incompleteWarnings: salvaged.incompleteWarnings,
          modelId: this.modelId,
          promptVersion: this.promptVersion,
        };
      }
    } catch (err) {
      throwIfAborted(input.signal, timeoutController.signal);
      if (err instanceof ProviderCallError && err.code === 'RUN_CANCELLED') {
        throw err;
      }
      throw classifyProviderError(err, {
        providerName: 'Gemini',
        envVarName: 'GEMINI_API_KEY',
        taskLabel: 'Video analysis',
      });
    } finally {
      if (requestTimeout !== undefined) {
        clearTimeout(requestTimeout);
      }
      linked.cleanup();
      if (remoteFileName) {
        await client.files.delete({ name: remoteFileName }).catch(() => undefined);
        if (input.onRemoteUploadCleared) {
          await input.onRemoteUploadCleared(remoteFileName).catch(() => undefined);
        }
      }
    }
  }
}

export class FixtureVideoAnalyzer implements VideoAnalyzerProvider {
  public readonly modelId = 'fixture/gemini-helium';
  public readonly promptVersion = VIDEO_OBSERVATION_PROMPT_VERSION;

  async analyzeVideo(input: AnalyzeVideoProviderInput): Promise<AnalyzeVideoProviderResult> {
    throwIfAborted(input.signal);
    const maxSec = Math.max(1, Math.floor((input.durationMs || 30_000) / 1000));
    const tBottleStart = Math.min(1.2, Math.max(0, maxSec - 1));
    const tBottleEnd = Math.min(tBottleStart + 1.8, maxSec);

    const raw = {
      summary:
        'Demo creator cut showing product introduction, on-screen overlay, and closing background shot.',
      observations: [
        {
          modality: 'visual' as const,
          startSec: tBottleStart,
          endSec: tBottleEnd,
          content: 'Minto bottle held up clearly in frame',
          verbatimText: null,
          uncertainty: null,
        },
        ...(maxSec >= 16
          ? [
              {
                modality: 'ocr' as const,
                startSec: 14.0,
                endSec: Math.min(17.2, maxSec),
                content: 'On-screen promo text reads SAVE20',
                verbatimText: 'SAVE20',
                uncertainty: null,
              },
              {
                modality: 'audio' as const,
                startSec: 14.5,
                endSec: Math.min(15.6, maxSec),
                content: 'Creator speaks promo code SAVE10 aloud',
                verbatimText: 'SAVE10',
                uncertainty: null,
              },
            ]
          : []),
      ],
      coverageLimitations: [],
      undetectedCues: maxSec >= 16 ? ['Closing phrase "Shop today" not detected'] : [],
    };

    const analysis = validateAndNormalizeGeminiAnalysis(raw, input.durationMs);
    return {
      analysis,
      modelId: this.modelId,
      promptVersion: this.promptVersion,
    };
  }
}
