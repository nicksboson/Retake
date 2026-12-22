# Retake — Progress & Decision Log

**Master context**: [Retake_CONTEXT.md](../Retake_CONTEXT.md)  
**Active stage** Stage 9 implemented locally. Live Gmail and Groq verification outstanding.
**Next work** Release checks and the separate hiring assignment follow-up.

---

## Completed Functionality

### Stage 1 | Capture the campaign brief
- Monorepo workspaces (`packages/contracts`, `packages/domain`, `apps/api`, `apps/web`) in strict TypeScript with ESLint and Jest.
- MongoDB persistence (`User`, `Workspace`, `Membership`, `Session`, `Campaign`, `BriefRevision`, `StagedUpload`, `IdempotencyRecord`, `AuditEvent`, `MigrationRecord`), isolated local private storage (`LocalPrivateStorageAdapter`), and safe server-side brief extraction (PDF in `worker_threads` `pdf-worker.cjs`, bounded DOCX ZIP+XML extraction, strict UTF-8 TXT, and paste).
- `/api/v1` endpoints with HTTP-only session cookies, CSRF verification, idempotency replay/conflict checks, workspace scoping, and redacted logs.
- React UI (`/`, `/campaigns/new`, `/campaigns/:id`, `/campaigns/:id/briefs/:briefId`) with segmented upload/paste intake, progress bar, preview, pre-save editing, character counts, recoverable error paths, and saved brief reopening across refreshes.

### Stage 2 | Extract and confirm the ad requirements
1. **Infrastructure & Background Worker (`apps/worker`)**
   - Added Redis (`redis:7-alpine`) to [docker-compose.yml](file:///d:/PROJECT/docker-compose.yml) alongside MongoDB 8.0 (`rs0`).
   - Built `@retake/worker` using BullMQ + `ioredis` (`WORKER_CONCURRENCY`, exponential backoff + jitter honoring `Retry-After`, deterministic `jobId`, and startup pending-job reconciliation via `JobService.reconcileStalledJobs`).
   - Implemented `GroqRequirementsExtractor` using `groq-sdk` (`openai/gpt-oss-120b`) with strict `json_schema` (`additionalProperties: false`, all keys required, explicit nullable types, `include_reasoning: false`, `reasoning_effort: 'low'`) and `FixtureRequirementsExtractor` for deterministic tests.

2. **Contracts, Models & Policies (`@retake/contracts`, `@retake/domain`)**
   - Extended contracts with `JobDto`, `RequirementDto`, `BriefConflictDto`, `REQUIREMENTS_EXTRACTION_JSON_SCHEMA`, and `RawProviderExtractionSchema`.
   - Added `RequirementModel` (separate `requirements` collection), `JobRecordModel` (`jobs` collection indexed by `{ state, updatedAt }`), and migration `002_stage2_requirements_jobs`.
   - Implemented extraction processing policies: HTML/script rejection (`assertSafeExtractionPayload`), long-brief paragraph chunking with overlap (`chunkBriefForExtraction`), duplicate merging preserving exception clauses (`mergeChunkRequirements`), strict `<` boundary normalization for `"under X seconds"` (`normalizeBoundaryItem`), verbatim quote verification against saved brief text (`verifySourceQuoteAgainstBrief`), and conflict retention/detection (`buildBriefConflicts`).

3. **Express API Endpoints (`apps/api`)**
   - `POST /api/v1/briefs/:id/extractions` (`202` queued via `BullMqExtractionDispatcher` with active-job deduplication).
   - `GET /api/v1/jobs/:id` (workspace-scoped status polling).
   - `GET /api/v1/briefs/:id/requirements`, `PATCH /api/v1/briefs/:id/requirements` (optimistic `expectedRevision` check, server-enforced `'human'` / `'ai_edited'` provenance), and `POST /api/v1/briefs/:id/confirm` (locks immutable snapshot; blocks `0` requirements or unresolved conflicts).

4. **React Requirements Workspace (`apps/web`)**
   - Added `/campaigns/:id/briefs/:briefId/requirements` ([RequirementsPage.tsx](file:///d:/PROJECT/apps/web/src/features/requirements/RequirementsPage.tsx), [RequirementRowCard.tsx](file:///d:/PROJECT/apps/web/src/features/requirements/RequirementRowCard.tsx)) with side-by-side original brief paragraphs, clickable quote locators, 2s visible-tab polling (`6s` hidden/error backoff), failure recovery (`Retry extraction` / `Continue manually`), inline **Edit**, **Split**, **Add**, **Move up/down**, **Remove**, conflict clarification, and confirmation locking that unlocks the **Video** step indicator.

### Stage 3 | Upload the creator video
1. **Infrastructure & Private Media Storage (`docker-compose.yml`, `@retake/domain`)**
   - Added Apache-2.0 S3-compatible object storage (`rustfs/rustfs:latest`, container `retake-s3` on ports `9000` / `9001`) to [docker-compose.yml](file:///d:/PROJECT/docker-compose.yml) and documented storage/video env configuration in [.env.example](file:///d:/PROJECT/.env.example).
   - Implemented pluggable private storage (`createStorageAdapter`) supporting `S3PrivateStorageAdapter` (`@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner`, bucket CORS enforcement when `corsOrigins` are passed by API startup, `HEAD` metadata, byte-range stream reads) and `LocalPrivateStorageAdapter` (HMAC-SHA256 expiring upload/playback tokens with HTTP `206 Partial Content` byte-range streaming via `apps/api/src/modules/storage/storage.router.ts`).

2. **Contracts, Models & Validation Policies (`@retake/contracts`, `@retake/domain`)**
   - Added [media/index.ts](file:///d:/PROJECT/packages/contracts/src/media/index.ts), [reviews/index.ts](file:///d:/PROJECT/packages/contracts/src/reviews/index.ts), `validate_video` job kind, and Stage 3 error codes (`VIDEO_*`, `BRIEF_NOT_CONFIRMED`, `STORAGE_TOKEN_*`).
   - Added `VideoVersionModel` (unique `{ campaignId, version }`), `AnalysisRunModel`, `VideoRepository`, `AnalysisRunRepository`, `VideoService`, `AnalysisRunService`, and migration `003_stage3_videos_runs`.
   - Implemented [video-validation.ts](file:///d:/PROJECT/packages/domain/src/policies/video-validation.ts): extension/MIME/byte-limit upload init checks, MP4 `ftyp` signature validation, JSON FFprobe parsing, H.264/VP9/AV1 video & optional AAC/Opus/MP3 audio validation, duration checks, portrait/landscape/square orientation classification, silent MP4 support, and `spawn` execution with fixed arguments and `shell: false`.

3. **Worker & API Endpoints (`apps/worker`, `apps/api`)**
   - Added `retake-validate-video` BullMQ queue (`BULLMQ_PREFIX`-scoped for isolated runs) and [validate-video.processor.ts](file:///d:/PROJECT/apps/worker/src/jobs/validate-video.processor.ts) verifying uploaded object existence, size (`VIDEO_SIZE_MISMATCH`), optional SHA-256 (`VIDEO_CHECKSUM_MISMATCH`), MP4 container signature, FFprobe metadata, and marking orphaned uploads cleanly.
   - Exposed `POST /api/v1/campaigns/:id/videos/init`, `GET /api/v1/campaigns/:id/videos`, `GET /api/v1/videos/:id`, `POST /api/v1/videos/:id/complete` (single-version double-completion guard returning existing `ready` version without duplicates), `GET /api/v1/videos/:id/playback`, `POST /api/v1/videos/:id/runs` (requires `confirmed` brief + `ready` video), `GET /api/v1/campaigns/:id/runs`, and `GET /api/v1/runs/:id`, plus periodic expired-upload cleanup on API startup.

4. **React Video Upload & Player Workspace (`apps/web`)**
   - Built [VideoUploadPage.tsx](file:///d:/PROJECT/apps/web/src/features/videos/VideoUploadPage.tsx) and [VideoPlayerPreview.tsx](file:///d:/PROJECT/apps/web/src/features/videos/VideoPlayerPreview.tsx) with client SHA-256 hashing (`crypto.subtle`), XHR upload progress/cancel/retry, worker validation status polling, uncropped `object-contain` portrait/landscape/square framing, automatic signed playback URL renewal preserving `currentTime`, and `AnalysisRun` initialization bound to the confirmed brief.

### Stage 4 | Run independent video and speech analysis
1. **Contracts, Models & Migrations (`@retake/contracts`, `@retake/domain`)**
   - Added [evidence/index.ts](file:///d:/PROJECT/packages/contracts/src/evidence/index.ts) (`ObservationDto`, `TranscriptSegmentDto`, `AudioOutcome`, `GEMINI_VIDEO_ANALYSIS_JSON_SCHEMA`, `RawGeminiVideoAnalysisSchema`) and extended `JobKind` (`analyze_video`, `transcribe_audio`), `JobResourceType` (`analysis_run`), and `AnalysisRunDto` summary/outcome fields.
   - Created `ObservationModel` (`observations`), `TranscriptSegmentModel` (`transcript_segments`), updated `AnalysisRunModel` & `JobRecordModel` enums, added migration `004_stage4_evidence_transcripts`, and built atomic replacement/count queries in [evidence.repository.ts](file:///d:/PROJECT/packages/domain/src/repositories/evidence.repository.ts).
   - Built [video-analysis.prompt.ts](file:///d:/PROJECT/packages/domain/src/prompts/video-analysis.prompt.ts) (`COMMON_MODEL_INSTRUCTION` + Gemini observation prompt passing confirmed requirements as attention cues) and [evidence-validation.ts](file:///d:/PROJECT/packages/domain/src/policies/evidence-validation.ts) (provider seconds -> integer ms translation, bounds & interval validation, HTML/XSS rejection, stream offset & overlapping-chunk timestamp rebasing, word/segment deduplication, and `silent_audio` noise filtering).

2. **Workers, FFmpeg & AI Providers (`apps/worker`)**
   - Built [ffmpeg-audio.ts](file:///d:/PROJECT/apps/worker/src/media/ffmpeg-audio.ts) using `spawn` (`shell: false`) with bounded buffers/timeouts for audio stream selection (`inspectAudioStreamForMp4`), 16 kHz mono PCM WAV extraction (`extractMonoWavFromMp4`), WAV RMS digital-silence detection (`computeWavSilenceMetrics`), and overlapping chunk splits (`splitWavIntoOverlappingChunks`).
   - Implemented [gemini-video-analyzer.ts](file:///d:/PROJECT/apps/worker/src/providers/gemini-video-analyzer.ts) (`@google/genai` `files.upload`, bounded `files.get` polling, `interactions.create` with `response_format` JSON Schema, `thinking_level: 'low'`, combined `AbortSignal` timeout + cancel linking, guaranteed `finally` `files.delete`, plus `FixtureVideoAnalyzer`) and [groq-whisper-transcriber.ts](file:///d:/PROJECT/apps/worker/src/providers/groq-whisper-transcriber.ts) (`groq-sdk` `whisper-large-v3` `verbose_json` segment+word transcription + `FixtureAudioTranscriber`).
   - Created [analyze-video.processor.ts](file:///d:/PROJECT/apps/worker/src/jobs/analyze-video.processor.ts) & [transcribe-audio.processor.ts](file:///d:/PROJECT/apps/worker/src/jobs/transcribe-audio.processor.ts) with parallel BullMQ queues (`retake-analyze-video`, `retake-transcribe-audio`), mid-flight cancellation checks, CAS run-state reconciliation (`AnalysisRunRepository`), `no_audio` / `silent_audio` / `transcribed` differentiation, daily-quota error handling, and startup temp + orphaned remote upload cleanup in [worker.ts](file:///d:/PROJECT/apps/worker/src/worker.ts).

3. **Express API & React Status UI (`apps/api`, `apps/web`)**
   - Extended `POST /api/v1/videos/:id/runs` to dispatch both Stage 4 queues cleanly and added `GET /api/v1/runs/:id`, `POST /api/v1/runs/:id/retry` (retrying only failed branches), `POST /api/v1/runs/:id/cancel`, and `POST /api/v1/runs/:id/proceed` (flagging affected checks uncertain after partial failure).
   - Built [AnalysisRunStatusCard.tsx](file:///d:/PROJECT/apps/web/src/features/videos/AnalysisRunStatusCard.tsx) inside [VideoUploadPage.tsx](file:///d:/PROJECT/apps/web/src/features/videos/VideoUploadPage.tsx) rendering independent Video Understanding & Speech Transcription status rows without invented percentages, explicit audio badges, selective failed-step retry, proceed-with-uncertain-checks, cancellation, and `2s`/`6s` visibility polling.

### Stage 5 | Present Gemini's results and reconcile the transcript
1. **Contracts, Models & Migrations (`@retake/contracts`, `@retake/domain`)**
   - Extended [evidence/index.ts](file:///d:/PROJECT/packages/contracts/src/evidence/index.ts) and [reviews/index.ts](file:///d:/PROJECT/packages/contracts/src/reviews/index.ts) with `SpeechConflictDto`, `ResolveSpeechConflictInputSchema`, `RunEvidenceQuerySchema`, `RunEvidenceSummarySchema`, `RunEvidenceResponseSchema`, `ResolveSpeechConflictResponseSchema`, `incompleteEvidenceWarnings` on `AnalysisRunDto`, and conflict counts on `AnalysisRunEvidenceCounts`.
   - Created `SpeechConflictModel` ([speech-conflict.model.ts](file:///d:/PROJECT/packages/domain/src/models/speech-conflict.model.ts)), updated `AnalysisRunModel` to store `incompleteEvidenceWarnings`, and added migration `005_stage5_speech_conflicts`.
   - Built [speech-reconciliation.ts](file:///d:/PROJECT/packages/domain/src/policies/speech-reconciliation.ts) (`reconcileSpeechStreams` comparing overlapping like-modality speech only — `gemini_audio` vs `whisper` within `SPEECH_ALIGNMENT_TOLERANCE_MS`, preserving exact numeric/promo codes, supporting Devanagari/Unicode scripts with `\p{L}\p{M}\p{N}`, and never treating `gemini_ocr` differences as speech conflicts).
   - Tightened [evidence-validation.ts](file:///d:/PROJECT/packages/domain/src/policies/evidence-validation.ts) to `MAX_MINOR_CLAMP_MS = 500` (no silent clamping of major out-of-bounds, negative, reversed, or end-without-start intervals) and added `salvageValidGeminiObservationsWithWarning`.
   - Built [evidence.service.ts](file:///d:/PROJECT/packages/domain/src/services/evidence.service.ts) (`EvidenceService` for post-commit conflict reconciliation, filtered/paginated `getRunEvidence`, lazy `ffprobe` observation materialization, and `resolveSpeechConflict` persistence + audit logging).

2. **Worker Re-request & Reconciliation (`apps/worker`)**
   - Updated [gemini-video-analyzer.ts](file:///d:/PROJECT/apps/worker/src/providers/gemini-video-analyzer.ts) to re-request invalid timestamped items once and then salvage valid items via `salvageValidGeminiObservationsWithWarning`, surfacing `incompleteWarnings`.
   - Wired post-transaction speech reconciliation (`reconcileSpeechConflictsForRun`) and `incompleteEvidenceWarnings` persistence into [analyze-video.processor.ts](file:///d:/PROJECT/apps/worker/src/jobs/analyze-video.processor.ts), [transcribe-audio.processor.ts](file:///d:/PROJECT/apps/worker/src/jobs/transcribe-audio.processor.ts), and [worker.ts](file:///d:/PROJECT/apps/worker/src/worker.ts).

3. **Express API & React Evidence Explorer UI (`apps/api`, `apps/web`)**
   - Exposed `GET /api/v1/runs/:id/evidence` and `POST /api/v1/runs/:id/conflicts/:conflictId/resolve` in [videos.router.ts](file:///d:/PROJECT/apps/api/src/modules/videos/videos.router.ts).
   - Built [RunResultsPage.tsx](file:///d:/PROJECT/apps/web/src/features/review/RunResultsPage.tsx) mounted at `/campaigns/:id/videos/:videoId/review` and `/campaigns/:id/runs/:runId/review` with **Overview**, **Visuals**, **Speech**, and **Conflicts** tabs, source pills, text search, cursor pagination (`Load more evidence`), incomplete/partial warning banners, and inline conflict resolution (`Keep Gemini`, `Keep Whisper`, `Both Uncertain`, `Custom transcript`).
   - Added timestamp `seekRequest` sync (`video.currentTime = startMs / 1000`, including `startMs = 0`) in [VideoPlayerPreview.tsx](file:///d:/PROJECT/apps/web/src/features/videos/VideoPlayerPreview.tsx) and automatic Stage 4 -> Stage 5 transition when an active run reaches `ready` in [AnalysisRunStatusCard.tsx](file:///d:/PROJECT/apps/web/src/features/videos/AnalysisRunStatusCard.tsx) + [VideoUploadPage.tsx](file:///d:/PROJECT/apps/web/src/features/videos/VideoUploadPage.tsx).

### Stage 6 | Assess each confirmed requirement
1. **Contracts, Models & Migrations (`@retake/contracts`, `@retake/domain`)**
   - Added [findings/index.ts](file:///d:/PROJECT/packages/contracts/src/findings/index.ts) (`FindingVerdict`, `FindingDto`, `FindingsSummary`, `OverrideFindingInputSchema`, `GetRunFindingsResponseSchema`, `OverrideFindingResponseSchema`, strict timestamp-free `REQUIREMENTS_ASSESSMENT_JSON_SCHEMA`, and `ASSESSMENT_CHUNK_COLLECTION_JSON_SCHEMA`), `assess_requirements` job kind, and `RUN_NOT_READY` error code.
   - Created `FindingModel` ([finding.model.ts](file:///d:/PROJECT/packages/domain/src/models/finding.model.ts)), `FindingRepository` ([finding.repository.ts](file:///d:/PROJECT/packages/domain/src/repositories/finding.repository.ts)), migration `006_stage6_findings`, and Stage 6 `stepStates.assessment` helpers on `AnalysisRunRepository`.
   - Built [deterministic-assessment.ts](file:///d:/PROJECT/packages/domain/src/policies/deterministic-assessment.ts): classifies `off_video` / `posting_metadata` -> `manual_off_video` (`uncertain` until supplied), `metadata` / `duration` -> strict in-code FFprobe checks (`durationMs < 45000` fails at `45000`, surfaces apparent conflicts with model wording), and `visual` / `ocr` / `audio` / `subjective` -> GPT OSS semantic assessment.
   - Built [requirement-assessment.prompt.ts](file:///d:/PROJECT/packages/domain/src/prompts/requirement-assessment.prompt.ts) and [requirement-assessment.ts](file:///d:/PROJECT/packages/domain/src/policies/requirement-assessment.ts): multi-chunk whole-cut evidence aggregation (`chunkIndexedEvidenceForAssessment`), server-side evidence resolution rejecting hallucinated/foreign/duplicate IDs, duplicate requirement rows, and generated timestamps, enforcing subjective -> `uncertain`, sampled prohibited absence -> `uncertain` (`"not detected"` != `"definitely absent"`), unresolved speech conflicts -> `uncertain`, branch failures -> `uncertain`, omitted-item fallback, and server-side effective verdict summary calculations (`scorePercentage: null` when `applicableCount === 0`).
   - Built [assessment.service.ts](file:///d:/PROJECT/packages/domain/src/services/assessment.service.ts) (`AssessmentService`).

2. **Worker Assessor & Queue Auto-Dispatch (`apps/worker`)**
   - Built `GroqRequirementsAssessor` & `FixtureRequirementsAssessor` ([groq-requirements-assessor.ts](file:///d:/PROJECT/apps/worker/src/providers/groq-requirements-assessor.ts)) supporting long-video chunk collection + single omitted-requirement subset retry.
   - Created [assess-requirements.processor.ts](file:///d:/PROJECT/apps/worker/src/jobs/assess-requirements.processor.ts) (`processAssessRequirementsJob`), registered `retake-assess-requirements` BullMQ queue/worker + stalled job recovery in [worker.ts](file:///d:/PROJECT/apps/worker/src/worker.ts), and wired automatic Stage 6 dispatch when Stage 4 finishes (`ready`) or proceeds past `partial`.

3. **Express API & React Assessment UI (`apps/api`, `apps/web`)**
   - Added [findings.router.ts](file:///d:/PROJECT/apps/api/src/modules/findings/findings.router.ts) (`PATCH /api/v1/findings/:id/override`) and extended [videos.router.ts](file:///d:/PROJECT/apps/api/src/modules/videos/videos.router.ts) with `GET /api/v1/runs/:id/findings` and `POST /api/v1/runs/:id/assess` plus Stage 6 queue dispatch in [extraction-dispatcher.ts](file:///d:/PROJECT/apps/api/src/queues/extraction-dispatcher.ts).
   - Built [AssessmentFindingsPanel.tsx](file:///d:/PROJECT/apps/web/src/features/review/AssessmentFindingsPanel.tsx) inside [RunResultsPage.tsx](file:///d:/PROJECT/apps/web/src/features/review/RunResultsPage.tsx) rendering server-computed counts, mandatory unresolved callout, verdict/override filter pills, stored `Observed evidence` jump-to-time controls (multiple occurrences supported), visibly separate `Suggested fix` callouts, and persistent reviewer verdict overrides.

### Stage 7 | Display the timestamped JSON in the review player
1. **Contracts, Domain Timeline Helpers & API (`@retake/contracts`, `@retake/domain`, `apps/api`)**
   - Added `RunReviewMarkerDtoSchema`, `RunReviewMarkerGroupDtoSchema`, and `RunReviewResponseSchema` in [reviews/index.ts](file:///d:/PROJECT/packages/contracts/src/reviews/index.ts).
   - Created [review-timeline.ts](file:///d:/PROJECT/packages/domain/src/policies/review-timeline.ts) (`computeMarkerPercent`, `msToPlaybackSeconds`, `formatPlaybackClock`, `buildReviewMarkersFromFindings` handling `startMs = 0`, repeated appearances, crowded marker grouping within `2.5%`, invalid/zero duration guards, and `wholeVideoFindingIds`).
   - Added `getRunReview` in [assessment.service.ts](file:///d:/PROJECT/packages/domain/src/services/assessment.service.ts) and exposed `GET /api/v1/runs/:id/review` in [videos.router.ts](file:///d:/PROJECT/apps/api/src/modules/videos/videos.router.ts) + `apiClient.getRunReview` in [api-client.ts](file:///d:/PROJECT/apps/web/src/lib/api-client.ts).

2. **Custom Review Player & Synchronized Findings Workspace (`apps/web`)**
   - Created [timeline.ts](file:///d:/PROJECT/apps/web/src/lib/timeline.ts) and [ReviewVideoPlayer.tsx](file:///d:/PROJECT/apps/web/src/features/review/ReviewVideoPlayer.tsx) with custom timeline scrubber, grouped clickable finding markers, crowded-marker popover picker, elapsed/duration clock, play/pause, volume/mute, speed (`0.5×`–`2×`), fullscreen, keyboard seek (`ArrowLeft`/`ArrowRight`/`Home`/`End`), and native controls fallback toggle.
   - Updated [AssessmentFindingsPanel.tsx](file:///d:/PROJECT/apps/web/src/features/review/AssessmentFindingsPanel.tsx) and [RunResultsPage.tsx](file:///d:/PROJECT/apps/web/src/features/review/RunResultsPage.tsx) with `All` / `Needs attention` / `Passed` / `Manual` / `Not applicable` filters, visually quiet passed cards, active-interval highlighting without forced scrolling, a dedicated `Whole video` section for untimed findings, and URL query persistence (`tab`, `filter`, `finding`) without storing signed playback URLs.

---

## Architectural Decision Log

| Date | Decision | Rationale |
|---|---|---|
| 2026-12-20 | Staged upload preview (`POST /briefs/extract` + `POST /campaigns/:id/briefs`) | Supports preview, character count, and pre-save editing without re-uploading bytes. |
| 2026-12-20 | Isolated `pdf-worker.cjs` (`worker_threads`) for PDF parsing | Enforces `256 MB` heap limit + hard timeout termination and clean Jest CJS/ESM loading. |
| 2026-12-20 | Partial unique index `{ slug: 1 }` (`$type: 'string'`) on `workspaces` | Prevents `E11000` collisions across slugless workspaces. |
| 2026-12-20 | Store `requirements` and `jobs` in separate MongoDB collections | Matches operational indexing (`state/updatedAt`, `briefId/orderIndex`) and keeps brief documents bounded. |
| 2026-12-20 | Server-enforced provenance (`human` for client-added rows, `ai_edited` on modified AI rows) | Prevents client provenance spoofing while tracking AI vs human requirements. |
| 2026-12-20 | Pluggable `ExtractionDispatcher` (`bullmq` in runtime, `inline` in Jest) | Exercises real Redis + BullMQ in runtime while keeping Jest integration tests fast and Redis-independent. |
| 2026-12-20 | RustFS (`rustfs/rustfs:latest`) for local S3 storage | Apache-2.0 drop-in S3 API on ports `9000`/`9001` without Docker Hub MinIO auth prompts. |
| 2026-12-20 | Configure `@aws-sdk/client-s3` with `requestChecksumCalculation: 'WHEN_REQUIRED'` and conditional `ensureBucket(corsOrigins)` | Prevents AWS SDK v3 from injecting `x-amz-checksum-crc32=AAAAAA==` into presigned `PUT` URLs (`400 BadDigest`) and keeps Worker startup from overwriting API CORS origins. |
| 2026-12-20 | Add configurable `BULLMQ_PREFIX` (`bull` default) | Enables isolated end-to-end verification instances on shared Redis without colliding with dev queues. |
| 2026-12-20 | Guard finalized storage objects and double-completion calls in `storage` + `VideoService` | Returns existing `ready` version on repeat `complete` and blocks overwrites via `409 VIDEO_ALREADY_VALIDATED`. |
| 2026-12-20 | Resolve `LOCAL_STORAGE_DIR` relative to monorepo root (`resolveLocalStorageDir`) & detach `WriteStream` backpressure listeners | Ensures `apps/api` and `apps/worker` share `.data/storage` when running via workspace scripts and prevents `MaxListenersExceededWarning` on multi-MB local stream uploads. |
| 2026-12-20 | Support `h264`, `vp9`, and `av1` video + optional `aac`, `opus`, `mp3` audio inside `.mp4` | Real creator/social MP4 cuts commonly use VP9 or AV1; all three play in modern browsers, preserve byte immutability, and work cleanly with Stage 4 FFmpeg/Gemini pipelines. |
| 2026-12-20 | Two independent Stage 4 BullMQ queues + CAS `reconcileRunState` | Lets video and audio pipelines scale and retry independently without one overwriting the other's completion status under concurrent completion. |
| 2026-12-20 | Link external `AbortSignal` + explicit request timeout on `@google/genai` `interactions.create` + track `activeRemoteUploads` on `AnalysisRun` | Guarantees bounded timeouts, immediate user cancellation, and crash-recovery deletion of uploaded Gemini files. |
| 2026-12-20 | Compute `audioOffsetMs = audio.start_time - video.start_time` + WAV RMS silence check before Whisper | Keeps Whisper speech aligned to the player timeline on delayed-audio MP4s and avoids hallucinated punctuation on pure silence or video-only clips. |
| 2026-12-20 | Compare like-modality speech only (`gemini_audio` vs `whisper`) and store `speech_conflicts` post-commit + lazily on read | Prevents written OCR promos (`SAVE20`) differing from spoken audio (`SAVE10`) from creating false speech conflicts, eliminates Mongo parallel-branch write conflicts, and supports existing Stage 4 runs seamlessly. |
| 2026-12-20 | Re-request invalid Gemini timing items once (`MAX_MINOR_CLAMP_MS = 500`), then salvage valid items with `incompleteEvidenceWarnings` | Avoids failing entire video runs on one bad interval while never silently clamping major timing mistakes. |
| 2026-12-20 | Auto-navigate from Stage 4 to `/campaigns/:id/videos/:videoId/review` only on transition to `ready`, plus explicit `"Open results & transcript"` link | Moves reviewers into Stage 5/6 immediately when analysis finishes without trapping users who navigate back to the Video step later. |
| 2026-12-20 | Restrict `deterministic` evaluation strictly to `modality === 'metadata' \| category === 'duration'` (`classifyRequirementEvaluationMode`) | Prevents Stage 2 AI tags from routing `visual`/`audio` rules away from GPT OSS, keeping FFprobe metadata deterministic while letting `openai/gpt-oss-120b` evaluate media observations/speech. |
| 2026-12-20 | Multi-chunk collection before synthesis (`ASSESSMENT_MAX_CONTEXT_CHARS`) + single omitted-subset retry + `ordered: true` batch `FindingModel.create` | Prevents false failure on long cuts without hitting provider context limits, satisfies Mongoose transaction semantics, and preserves original `verdict` per run across overrides and re-analysis. |
| 2026-12-20 | Group crowded timeline markers within `2.5%` and keep active-interval highlights non-scrolling | Keeps dense short-cut timelines clickable via an accessible picker while ensuring playback time updates never hijack the reviewer's reading scroll position. |

---

## Verification Results (Stages 1–7)

| Check | Command | Result |
|---|---|---|
| TypeScript check (all 5 packages) | `npm run typecheck` | Passed (0 errors) |
| ESLint check | `npm run lint` | Passed (0 errors, 0 warnings) |
| Production build (all 5 packages) | `npm run build` | Passed (`apps/web/dist` bundled by Vite) |
| Full Jest suite (`unit`, `web`, `integration`) | `npm run test:all` | Passed — **23/23 suites, 100/100 tests** (including Stage 7 timeline math/grouping unit tests and ReviewVideoPlayer/URL/keyboard/filter UI tests) |

---

## Stage 8 | Reviewer notes

Implemented API, shared validation, MongoDB indexes, and review panel. N captures the paused video time in integer milliseconds, including zero. If metadata is unavailable the editor opens in whole-video mode. Timed notes have separate player markers. Reviewers can edit text and ranges, link findings, resolve, reopen, dismiss and delete with confirmation. A modal protects in-progress edits and failed saves retain text.

Manual notes belong to a video version. Finding-linked notes additionally belong to the analysis run. A deterministic identifier and unique partial index prevent duplicate AI suggestions. Original evidence remains untouched. Soft deletion prevents dismissed suggestions from reappearing. Bulk inclusion applies eligible suggestions individually with revision checks. Internal, resolved and disputed notes are excluded. Manual creation retries use a client UUID scoped to the reviewer and cut.

Stage 8 passed Edge desktop and mobile review checks before Stage 9 work began. The browser test now continues through draft generation and simulation.

## Stage 9 | Summary, email and Gmail

One current draft per reviewer and run. The server rechecks selected note revisions and eligibility before writing and sending. The private summary uses effective counts, human overrides and speech conflict counts. A review fingerprint conservatively invalidates drafts after changes, even edits to private notes. Regeneration replaces the preview after confirmation. Mail history records revision, sender, claim time, status and provider ID where available.

Template mode is the default. Optional Groq structured output supplies the greeting, subject and closing, with verbatim instructions checked for complete exact ID coverage. Identical requests at the same time are grouped. The server inserts timestamps. Approval requires explicit action and a cleared review.

Google OAuth uses session-bound state, PKCE, verified identity, send-only mailbox scope, encrypted refresh tokens, disconnection and revocation. The API claims the exact draft revision atomically. An ambiguous submission never retries automatically. Local development defaults to the MongoDB sink. Tests force simulation. See README and .env.example for configuration.

## Verification (Stages 1-9)

- npm run lint and npm run typecheck passed.
- npm run build passed for all five workspaces. Vite reported a main JavaScript bundle above 500 kB.
- node node_modules/jest/bin/jest.js --runInBand --silent passed 25 suites and 105 tests.
- node tests/run-browser.cjs passed with Edge at 1280 and 360 pixels. Used a generated portrait MP4, temporary MongoDB, real HTTP API and local MIME sink. Additional checks cover rollback after a failed request, state denial and replay, mocked Groq payload privacy, simultaneous sends, stale notes and edited MIME. The local Vite campaign list and intake loaded in Edge.
- Live Groq email generation, real OAuth consent, refresh, revocation and Gmail acceptance were not exercised. No external email was sent. Production identity, retention, deployment, consent verification, load tests, sample onboarding, quotas and billing remain separate.

### Direct drafts from Needs attention

Added individual and bulk finding selection, one-click editable template drafts and a Gmail compose handoff for installations without direct sending. Notes remain independent. Opening the Gmail link needs explicit consent because the browser URL contains the email. Live Gmail delivery remains untested.

### Campaign deletion

Owner-only deletion from the campaign list and detail page requires confirmation. A MongoDB transaction removes the campaign, revisions, requirements, videos, runs, related job records, evidence, findings, notes, drafts, pending OAuth state and local test messages. Audit events remain. Private file cleanup is queued durably and attempted after commit, on API startup and every five minutes. A second pass handles outstanding upload URLs. Connected Gmail accounts and previously sent messages remain untouched.

### Brief upload recovery

The development proxy returned an empty HTTP 500 when the API listener on port 4000 was down. The original process exit reason was unavailable. Added a shared-package build before dev startup and bounded retries for local MongoDB startup. Temporary failures keep the File in the form for Retry upload. Invalid documents still offer replacement or paste. Verified both project PDFs in Edge, including a simulated proxy outage and same-file recovery. Test previews were discarded.

### Simplified brief intake and requirements

File selection now parses and saves a revision and queues extraction before opening the checklist. Review text first preserves manual preview and save-only intake. The processing view follows upload, persisted job status and checklist loading. Requirements use horizontal cards with conditional timing. The original brief, advanced settings and source links remain accessible. The req_v2 prompt requests concise creator instructions and distinguishes timed appearances from total duration. Existing saved requirements are retained without automatic re-extraction.

## Stage 10 | Clerk authentication, Free/Pro workspace tiers & Razorpay Test Mode billing

Integrated `@clerk/react` and `@clerk/express` alongside existing `dev` mode so Clerk-authenticated users receive fresh isolated `free` workspaces (`FREE_ANALYSIS_LIMIT=3` completed runs + `1` free pre-populated Minto sample workflow outside paid quota), separate from `dev-default-workspace`.

### Architectural Decisions
- **Clerk identity + webhook provisioning**: Added `AUTH_MODE=clerk` support in `env.ts` and `requireAuth` middleware using `@clerk/express` `getAuth(req)`, provisioning a dedicated `free` workspace per Clerk user on first session request or verified `user.created`/`user.updated` Svix webhooks at `POST /api/v1/webhooks/clerk`.
- **Atomic quota accounting (`QuotaService`)**: Real analysis runs reserve capacity atomically before enqueue (`analysesReserved`), settle permanently on completion (`ready`), and release cleanly on terminal failure or cancellation so failed/cancelled cuts never burn user quota. `402 QUOTA_EXCEEDED` blocks new analysis runs at limit while keeping saved findings, notes, and email drafts readable and editable.
- **Razorpay Test Mode (`$49 USD`) & HMAC security**: `POST /api/v1/billing/razorpay/order` creates `USD` orders (`4900` subunits by default), `POST /api/v1/billing/razorpay/verify` validates timing-safe HMAC-SHA256 signatures and atomically upgrades the workspace to `pro` (`50` analyses), `POST /api/v1/webhooks/razorpay` verifies raw-body signatures with replay protection (`WebhookEventLogModel` claim before the MongoDB transaction), and `onTierUpgraded` syncs `publicMetadata` (`planTier`, `analysisLimit`) back to Clerk.
- **UI & mobile layout**: Added the header Free/Pro quota badge, workspace plan/Razorpay Checkout upgrade modal (`BillingContext`), Clerk sign-in gate and `/sign-in` + `/sign-up` routes, Free Sample launchers (`CampaignsListPage`, `VideoUploadPage`, upgrade modal), and `402` upgrade prompts. Fixed mobile (`390px`) header collision by gating primary navigation behind authentication and wrapping secondary navigation cleanly below `md`.
- **Product Landing Page (`/` unauthenticated + `/welcome`)**: Replaced the bare signed-out login card with a responsive, section-based landing page (`LandingPage.tsx`): a full-viewport (`100svh`) Hero featuring the WebGL2 React Bits `<Plasma />` backdrop with no top navbar, followed by distinct dark sections for the interactive Minto review workbench, three core review questions, four-stage workflow pipeline, control/privacy guarantees, Free ($0 / 3 analyses + 1 sample) vs Pro ($49/mo / 50 analyses) plans, and sign-in CTA. The header navbar glides in cleanly once scrolled past `#landing-hero`.
- **Site-Wide Dark Mode Default**: Configured Retake (`index.html`, `Layout.tsx`, `main.tsx` Clerk dark variables, `LandingPage.tsx`, and `/sign-in` / `/sign-up` routes) to launch in obsidian dark mode by default while preserving the light/dark switch cleanly.

### Verification (Stage 10)
- Added `tests/integration/billing-clerk-quota.integration.test.ts` (isolated Clerk user workspaces, idempotent Free Sample launch outside quota with seeded findings/notes, reserve/cancel/fail/settle lifecycle, `402 QUOTA_EXCEEDED`, Razorpay `$49 USD` checkout order + HMAC verification, webhook signature/replay guard, and `onTierUpgraded` callback) and `tests/web/billing-clerk-ui.test.tsx`.
- Verified with `npm run typecheck`, `npm run lint`, `npm run build`, `npx -y clerk@latest doctor`, `npm run test:all` (27 suites / 114 tests), and live browser inspection of `http://localhost:5173/`, `/sign-in`, `/sign-up`, desktop (`1440x900`), and mobile (`390x844`).
- Pending user configuration: Add live Razorpay Test Mode keys (`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) to `.env` to execute live Razorpay Checkout popups in development.

