import {
  ASSESSMENT_CHUNK_COLLECTION_JSON_SCHEMA,
  RawGptChunkCollectionSchema,
  REQUIREMENTS_ASSESSMENT_JSON_SCHEMA,
} from '@retake/contracts';
import {
  ASSESSMENT_CHUNK_CHARS,
  ASSESSMENT_MAX_CONTEXT_CHARS,
  ASSESSMENT_PROMPT_VERSION,
  AppError,
  buildAssessmentChunkMessages,
  buildRequirementAssessmentMessages,
  chunkIndexedEvidenceForAssessment,
  estimateEvidencePromptChars,
  validateAndResolveGptAssessmentBatch,
  type AnalysisRunDoc,
  type IndexedEvidenceRecord,
  type RequirementDoc,
  type SpeechConflictDoc,
  type ValidatedGptAssessmentEntry,
} from '@retake/domain';
import Groq from 'groq-sdk';
import {
  classifyProviderError,
  isConfiguredApiKey,
  ProviderCallError,
} from './provider-errors';

export interface AssessRequirementsProviderInput {
  campaignTitle: string;
  brandName: string | null;
  requirements: RequirementDoc[];
  evidence: IndexedEvidenceRecord[];
  evidenceById: Map<string, IndexedEvidenceRecord>;
  run: AnalysisRunDoc;
  conflicts: SpeechConflictDoc[];
  signal?: AbortSignal;
}

export interface AssessRequirementsProviderResult {
  resolvedByReqId: Map<string, ValidatedGptAssessmentEntry>;
  omittedRequirementIds: string[];
  modelId: string;
  promptVersion: string;
}

export interface RequirementsAssessorProvider {
  readonly modelId: string;
  readonly promptVersion: string;
  assessRequirements(
    input: AssessRequirementsProviderInput
  ): Promise<AssessRequirementsProviderResult>;
}

function parseProviderJsonResponse(rawContent: string | null, label: string): unknown {
  if (!rawContent) {
    throw new ProviderCallError({
      code: 'PROVIDER_INVALID_OUTPUT',
      statusCode: 422,
      message: `Model returned an empty response during ${label}.`,
      retryable: true,
    });
  }
  try {
    return JSON.parse(rawContent);
  } catch (err) {
    throw new ProviderCallError({
      code: 'PROVIDER_INVALID_OUTPUT',
      statusCode: 422,
      message: `Model returned malformed JSON during ${label}.`,
      retryable: true,
      cause: err,
    });
  }
}

export class GroqRequirementsAssessor implements RequirementsAssessorProvider {
  public readonly modelId: string;
  public readonly promptVersion = ASSESSMENT_PROMPT_VERSION;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxContextChars: number;
  private readonly clientFactory:
    | ((apiKey: string, timeoutMs: number) => Groq)
    | undefined;

  constructor(options: {
    apiKey: string;
    modelId?: string;
    timeoutMs?: number;
    maxContextChars?: number;
    clientFactory?: (apiKey: string, timeoutMs: number) => Groq;
  }) {
    this.apiKey = options.apiKey;
    this.modelId = options.modelId ?? 'openai/gpt-oss-120b';
    this.timeoutMs = options.timeoutMs ?? 45_000;
    this.maxContextChars = options.maxContextChars ?? ASSESSMENT_MAX_CONTEXT_CHARS;
    this.clientFactory = options.clientFactory;
  }

  private createClient(): Groq {
    if (!isConfiguredApiKey(this.apiKey, 'your_groq_api_key_here')) {
      throw new ProviderCallError({
        code: 'PROVIDER_NOT_CONFIGURED',
        statusCode: 503,
        message: 'GROQ_API_KEY is not configured. Add a valid key to run requirement assessment.',
        retryable: false,
      });
    }
    if (this.clientFactory) {
      return this.clientFactory(this.apiKey, this.timeoutMs);
    }
    return new Groq({
      apiKey: this.apiKey,
      timeout: this.timeoutMs,
      maxRetries: 0,
    });
  }

  private async runStructuredChat(params: {
    client: Groq;
    messages: Array<{ role: 'system' | 'user'; content: string }>;
    schemaName: string;
    schema: Record<string, unknown>;
    signal?: AbortSignal;
    label: string;
  }): Promise<unknown> {
    let rawContent: string | null = null;
    try {
      const completion = await params.client.chat.completions.create(
        {
          model: this.modelId,
          messages: params.messages,
          temperature: 0,
          max_completion_tokens: 4096,
          include_reasoning: false,
          reasoning_effort: 'low',
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: params.schemaName,
              strict: true,
              schema: params.schema,
            },
          },
        },
        {
          timeout: this.timeoutMs,
          ...(params.signal ? { signal: params.signal } : {}),
        }
      );
      rawContent = completion.choices[0]?.message?.content ?? null;
    } catch (err) {
      throw classifyProviderError(err, {
        providerName: 'Groq',
        envVarName: 'GROQ_API_KEY',
        taskLabel: 'Requirement assessment',
      });
    }

    return parseProviderJsonResponse(rawContent, params.label);
  }

  async assessRequirements(
    input: AssessRequirementsProviderInput
  ): Promise<AssessRequirementsProviderResult> {
    if (input.requirements.length === 0) {
      return {
        resolvedByReqId: new Map(),
        omittedRequirementIds: [],
        modelId: this.modelId,
        promptVersion: this.promptVersion,
      };
    }

    const client = this.createClient();
    const totalEvidenceChars = estimateEvidencePromptChars(input.evidence);

    let evidenceForSynthesis = input.evidence;
    let chunkFindingsSummary: string | undefined;

    // For long cuts exceeding context limits, collect matching evidence across all chunks first
    // before evaluating presence/absence across the full video.
    if (totalEvidenceChars > this.maxContextChars) {
      const chunks = chunkIndexedEvidenceForAssessment(
        input.evidence,
        Math.min(ASSESSMENT_CHUNK_CHARS, this.maxContextChars)
      );
      const matchedIds = new Set<string>();
      const summaryLines: string[] = [];

      for (let i = 0; i < chunks.length; i += 1) {
        const chunk = chunks[i]!;
        const chunkValidIds = new Set(chunk.map((item) => item.evidenceId));
        const messages = buildAssessmentChunkMessages({
          requirements: input.requirements,
          evidenceChunk: chunk,
          chunkIndex: i,
          totalChunks: chunks.length,
        });

        const rawChunkJson = await this.runStructuredChat({
          client,
          messages,
          schemaName: 'assessment_chunk_collection_v1',
          schema: ASSESSMENT_CHUNK_COLLECTION_JSON_SCHEMA as unknown as Record<string, unknown>,
          ...(input.signal ? { signal: input.signal } : {}),
          label: `evidence chunk collection (${i + 1}/${chunks.length})`,
        });

        const parsedChunk = RawGptChunkCollectionSchema.safeParse(rawChunkJson);
        if (!parsedChunk.success) {
          throw new ProviderCallError({
            code: 'PROVIDER_INVALID_OUTPUT',
            statusCode: 422,
            message: 'Model returned invalid chunk collection schema during long-video assessment.',
            retryable: true,
          });
        }

        for (const candidate of parsedChunk.data.candidates) {
          const validInChunk = candidate.matchedEvidenceIds.filter((id) => chunkValidIds.has(id));
          for (const evId of validInChunk) {
            matchedIds.add(evId);
          }
          if (candidate.chunkNotes.trim()) {
            summaryLines.push(
              `Chunk ${i + 1}/${chunks.length} [${candidate.requirementId}]: ${candidate.chunkNotes.trim()} (refs: ${validInChunk.join(', ') || 'none'})`
            );
          }
        }
      }

      // Preserve matched references plus ffprobe & speech conflict observations across the full cut
      const conflictIds = new Set<string>();
      for (const cnf of input.conflicts) {
        conflictIds.add(cnf.geminiEvidenceId);
        for (const wid of cnf.whisperEvidenceIds) {
          conflictIds.add(wid);
        }
      }

      evidenceForSynthesis = input.evidence.filter(
        (item) =>
          matchedIds.has(item.evidenceId) ||
          item.source === 'ffprobe' ||
          conflictIds.has(item.evidenceId)
      );
      if (summaryLines.length > 0) {
        chunkFindingsSummary = summaryLines.join('\n');
      }
    }

    const requestBatch = async (
      reqs: RequirementDoc[],
      correctionNote?: string
    ): Promise<ReturnType<typeof validateAndResolveGptAssessmentBatch>> => {
      const messages = buildRequirementAssessmentMessages({
        campaignTitle: input.campaignTitle,
        brandName: input.brandName,
        requirements: reqs,
        evidence: evidenceForSynthesis,
        run: input.run,
        conflicts: input.conflicts,
        chunkFindingsSummary,
        correctionNote,
      });

      const rawJson = await this.runStructuredChat({
        client,
        messages,
        schemaName: 'requirements_assessment_v1',
        schema: REQUIREMENTS_ASSESSMENT_JSON_SCHEMA as unknown as Record<string, unknown>,
        ...(input.signal ? { signal: input.signal } : {}),
        label: 'requirement assessment',
      });

      try {
        return validateAndResolveGptAssessmentBatch({
          rawJson,
          expectedRequirementIds: reqs.map((r) => r._id),
          validEvidenceById: input.evidenceById,
        });
      } catch (err) {
        if (err instanceof AppError) {
          throw new ProviderCallError({
            code: 'PROVIDER_INVALID_OUTPUT',
            statusCode: 422,
            message: err.message,
            retryable: true,
            cause: err,
          });
        }
        throw err;
      }
    };

    const firstPass = await requestBatch(input.requirements);
    const resolvedByReqId = new Map(firstPass.resolvedByReqId);
    let omittedRequirementIds = firstPass.omittedRequirementIds;

    // On missing coverage, retry ONLY the omitted subset once, then let domain flag remaining gaps.
    if (omittedRequirementIds.length > 0) {
      const omittedSet = new Set(omittedRequirementIds);
      const omittedReqs = input.requirements.filter((r) => omittedSet.has(r._id));
      const retryPass = await requestBatch(
        omittedReqs,
        `Your previous response omitted requirementId(s): ${omittedRequirementIds.join(', ')}. Assess ONLY these omitted requirements.`
      );
      for (const [reqId, entry] of retryPass.resolvedByReqId.entries()) {
        resolvedByReqId.set(reqId, entry);
      }
      omittedRequirementIds = retryPass.omittedRequirementIds;
    }

    return {
      resolvedByReqId,
      omittedRequirementIds,
      modelId: this.modelId,
      promptVersion: this.promptVersion,
    };
  }
}

export class FixtureRequirementsAssessor implements RequirementsAssessorProvider {
  public readonly modelId = 'fixture/openai/gpt-oss-120b';
  public readonly promptVersion = ASSESSMENT_PROMPT_VERSION;

  async assessRequirements(
    input: AssessRequirementsProviderInput
  ): Promise<AssessRequirementsProviderResult> {
    const resolvedByReqId = new Map<string, ValidatedGptAssessmentEntry>();

    for (const req of input.requirements) {
      const matchingRefs = input.evidence
        .filter((ev) => {
          if (req.modality === 'audio' && (ev.source === 'whisper' || ev.source === 'gemini_audio')) {
            return true;
          }
          if (req.modality === 'ocr' && ev.source === 'gemini_ocr') return true;
          if (req.modality === 'visual' && ev.source === 'gemini_visual') return true;
          return false;
        })
        .slice(0, 2)
        .map((ev) => ({
          evidenceId: ev.evidenceId,
          source: ev.source,
          startMs: ev.startMs,
          endMs: ev.endMs,
          quote: ev.quote,
        }));

      const isSubjective =
        req.category === 'subjective_direction' || req.modality === 'subjective';
      const isProhibited =
        req.category === 'prohibited' ||
        req.operator === 'absent' ||
        req.operator === 'excludes';

      resolvedByReqId.set(req._id, {
        raw: {
          requirementId: req._id,
          verdict: isSubjective || isProhibited || matchingRefs.length === 0 ? 'uncertain' : 'satisfied',
          confidence: matchingRefs.length > 0 && !isSubjective ? 'high' : 'low',
          rationale:
            matchingRefs.length > 0
              ? `Supported by stored evidence (${matchingRefs.map((r) => r.evidenceId).join(', ')}).`
              : 'No conclusive stored evidence detected for this requirement.',
          evidenceIds: matchingRefs.map((r) => r.evidenceId),
          suggestedFix: null,
          notDetectedOnly: matchingRefs.length === 0 || isProhibited,
        },
        resolvedRefs: matchingRefs,
      });
    }

    return {
      resolvedByReqId,
      omittedRequirementIds: [],
      modelId: this.modelId,
      promptVersion: this.promptVersion,
    };
  }
}
