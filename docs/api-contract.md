# Retake API Contract (Stages 1-9)

Base prefix: `/api/v1`

All mutating endpoints require:
1. Valid HTTP-only session cookie (`retake_sid`)
2. Matching `X-CSRF-Token` header (returned by `/auth/session` and `/auth/dev-session`)
3. Optional `Idempotency-Key` header on creation/extraction/confirm endpoints

## Canonical error envelope

```json
{
  "error": {
    "code": "BRIEF_NO_TEXT",
    "message": "We could not read text from this file. Paste the brief or upload a searchable PDF.",
    "requestId": "req_...",
    "retryable": false
  }
}
```

## Stage 1 Endpoints

### `GET /api/v1/health`
Returns database readiness (`200` when connected, `503` when disconnected).

### `GET /api/v1/auth/session`
Returns active authenticated user, active workspace, `csrfToken`, and `authMode` (`200` or `401`).

### `POST /api/v1/auth/dev-session`
Development-only endpoint (`NODE_ENV !== 'production'` and `AUTH_MODE === 'dev'`). Initializes an HTTP-only session cookie for the configured dev reviewer and default workspace (`201`).

### `POST /api/v1/auth/logout`
Revokes the active session in MongoDB and clears the cookie (`204`).

### `POST /api/v1/campaigns`
Creates a campaign scoped to the session workspace (`201`).

### `GET /api/v1/campaigns`
Cursor-paginated list of campaigns in the session workspace (`200`, `{ items, nextCursor }`).

### `GET /api/v1/campaigns/:id`
Fetches one campaign scoped to the session workspace, including `currentBrief` summary (`200` or `404`).

### `POST /api/v1/briefs/extract`
Extracts and validates uploaded `.pdf`, `.docx`, or UTF-8 `.txt` brief (`200` `ExtractedBriefPreview`).

### `DELETE /api/v1/briefs/staged/:stagedUploadId`
Discards an unconsumed staged upload scoped to the session workspace (`204`).

### `POST /api/v1/campaigns/:id/briefs`
Persists a new draft `BriefRevision` (`201`) from `paste`, `staged_upload`, or `multipart/form-data`.

### `GET /api/v1/briefs/:id`
Returns a persisted `BriefRevisionDto` scoped to the session workspace (`200` or `404`).

---

## Stage 2 Endpoints

### `POST /api/v1/briefs/:id/extractions`
Queues background requirements extraction (`openai/gpt-oss-120b` via BullMQ/Redis) for a draft brief (`202`, `{ job, statusUrl }`).
- Deduplicates active `queued`/`running` jobs for the same brief.
- Returns `409 BRIEF_ALREADY_CONFIRMED` if the brief revision is already confirmed.

### `GET /api/v1/jobs/:id`
Returns workspace-scoped job status (`200`, `{ job }`, or `404`).
- States: `queued`, `running`, `succeeded`, `failed`, `cancelled`.

### `GET /api/v1/briefs/:id/requirements`
Returns `{ brief, requirements, conflicts, openQuestions, latestJob }` scoped to the session workspace (`200` or `404`).

### `PATCH /api/v1/briefs/:id/requirements`
Saves added, edited, split, reordered, or removed requirement rows and conflict clarifications (`200`).
- Requires `expectedRevision` matching `brief.requirementsRevision` (`409 REVISION_CONFLICT` if stale).
- Returns `409 BRIEF_ALREADY_CONFIRMED` if the brief is already confirmed.
- Enforces server provenance (`ai`, `ai_edited`, `human`), HTML/script rejection, and quote verification against saved brief text.

### `POST /api/v1/briefs/:id/confirm`
Locks the validated requirement checklist snapshot on `BriefRevision` (`status: "confirmed"`, `confirmedAt` timestamp, `200`).
- Rejects `0` requirements (`422 REQUIREMENTS_EMPTY`), unresolved conflicts (`422 CONFLICTS_UNRESOLVED`), stale `expectedRevision` (`409 REVISION_CONFLICT`), or re-confirmation (`409 BRIEF_ALREADY_CONFIRMED`).

---

## Stage 3 Endpoints

### `POST /api/v1/campaigns/:id/videos/init`
Initializes a scoped `VideoVersion` (`processingState: "pending_upload"`) and returns a short-lived signed upload target (`201`, `{ video, upload: { method: "PUT", url, headers, expiresAt } }`).
- Enforces `.mp4` extension, `video/mp4` MIME, and max byte cap (`400`/`413` `VIDEO_FILE_TOO_LARGE`, `415` `VIDEO_UNSUPPORTED_FORMAT`).
- Scopes storage object key to `workspaces/{workspaceId}/campaigns/{campaignId}/videos/{videoId}/v{version}/source.mp4`.

### `GET /api/v1/campaigns/:id/videos`
Lists uploaded/pending `VideoVersion` records for a campaign scoped to the session workspace (`200`, `{ items }`).

### `GET /api/v1/videos/:id`
Returns one `VideoVersionDto` (including FFprobe metadata and failure fields) scoped to the session workspace (`200` or `404`).

### `POST /api/v1/videos/:id/complete`
Claims a `pending_upload` video version for background worker verification (`size`, optional `expectedSha256`, MP4 signature + FFprobe container/video/audio/duration checks) and queues a `validate_video` job (`202`, `{ video, job, statusUrl }`).
- Double-completion guard: returns `200` with `{ video, job: null, statusUrl: null }` for `ready` videos without creating duplicate versions, or `202` with the existing active job if already `validating`.
- Returns `409 VIDEO_ALREADY_VALIDATED` if the upload previously `failed`, and `422 VIDEO_UPLOAD_EXPIRED` if expired.

### `GET /api/v1/videos/:id/playback`
Issues a short-lived signed playback URL (`200`, `{ url, expiresAt, ttlSeconds }`) for a `ready` video scoped to the session workspace.
- Returns `409 VIDEO_NOT_READY` if `processingState !== "ready"`.

### `POST /api/v1/videos/:id/runs`
Creates a queued `AnalysisRun` binding a `ready` video version to a `confirmed` brief revision and dispatches both independent Stage 4 worker jobs (`analyze_video` & `transcribe_audio`) (`201`, `{ run, jobs, evidenceCounts }`).
- Rejects unready videos (`409 VIDEO_NOT_READY`) and draft/unconfirmed brief revisions (`409 BRIEF_NOT_CONFIRMED`), or cross-campaign brief/video mismatches.

### `GET /api/v1/campaigns/:id/runs`
Lists `AnalysisRun` records for a campaign scoped to the session workspace (`200`, `{ items }`).

### `GET /api/v1/runs/:id`
Fetches one `AnalysisRun` record along with its Stage 4 job rows and evidence counts scoped to the session workspace (`200`, `{ run, jobs, evidenceCounts }`, or `404`).

### Signed Local Storage Routes (`STORAGE_DRIVER=local`)
- `PUT /api/v1/storage/upload/:token` — Verifies HMAC signature, expiry, `Content-Type`, and `pending_upload` state (`409 VIDEO_ALREADY_VALIDATED` blocks overwriting finalized videos) before writing the private MP4 stream.
- `GET /api/v1/storage/playback/:token` — Verifies HMAC playback token and serves MP4 streams with HTTP `206 Partial Content` byte-range support (`416` on unsatisfiable range, `401 STORAGE_TOKEN_EXPIRED` on expired tokens).

---

## Stage 4 Endpoints

### `POST /api/v1/runs/:id/retry`
Retries **only** failed Stage 4 branch(es) (`videoUnderstanding` and/or `audioTranscription`) without re-running completed branches (`202`, `{ run, jobs, evidenceCounts }`).
- Rejects runs not in `partial` or `failed` state (`409 RUN_NOT_RETRYABLE`).

### `POST /api/v1/runs/:id/cancel`
Cancels queued/running Stage 4 jobs and marks active run steps `cancelled` (`200`, `{ run, jobs, evidenceCounts }`). Workers discard in-flight outputs and still run temp/remote file cleanup.

### `POST /api/v1/runs/:id/proceed`
Records the reviewer's explicit decision to continue from a `partial` Stage 4 run (`proceedWithPartialEvidence: true`, `uncertainChecksFlagged: true`), transitioning `run.state` to `ready` so Stage 5/6 flag affected checks uncertain (`200`, `{ run, jobs, evidenceCounts }`).

---

## Stage 5 Endpoints

### `GET /api/v1/runs/:id/evidence`
Returns the normalized chronological evidence timeline, transcript segments, speech conflicts, and summary metadata for an `AnalysisRun` scoped to the session workspace (`200` or `404`), without exposing raw provider responses or private storage metadata (`storageKey`, `sha256`).
- Query parameters:
  - `tab`: `'overview' | 'visuals' | 'speech' | 'conflicts' | 'all'` (default `'overview'`)
  - `source`: `'all' | 'gemini_visual' | 'gemini_ocr' | 'gemini_audio' | 'whisper' | 'ffprobe'` (default `'all'`)
  - `q`: optional case-insensitive text search across observation content, verbatim quotes, uncertainty notes, transcript text, and conflict quotes
  - `cursor`: opaque pagination offset cursor (`nextCursor` in response when additional items exist)
  - `limit`: `1..100` (default `50`)
- Response: `{ run, summary, observations, transcriptSegments, conflicts, nextCursor }`, where `summary` includes `incompleteEvidenceWarnings`, `coverageLimitations`, `undetectedCues`, `audioOutcome`, `audioLanguage`, and item/conflict counts. Materializes `ffprobe` video metadata observations lazily on first read if not already present.

### `POST /api/v1/runs/:id/conflicts/:conflictId/resolve`
Persists the reviewer's resolution choice for an overlapping spoken discrepancy between `gemini_audio` and `whisper` (`200`, `{ conflict, unresolvedConflictCount }`, or `404` / `422`).
- Requires CSRF token and `Idempotency-Key` support.
- Body: `{ choice: 'keep_gemini' | 'keep_whisper' | 'custom' | 'both_uncertain', resolvedText?: string | null, note?: string | null }`. `choice: 'custom'` requires non-empty `resolvedText`.
- Preserves both verbatim `geminiText` and `whisperText` quotes while updating `status: 'resolved'`, `resolvedText`, `resolutionNote`, `resolvedAt`, and recording a `speech_conflict.resolved` audit event.

---

## Stage 6 Endpoints

### `GET /api/v1/runs/:id/findings`
Returns the deterministic + GPT OSS requirement assessment findings and server-computed `FindingsSummary` for an `AnalysisRun` scoped to the session workspace (`200` or `404`).
- Each `FindingDto` includes `verdict` (original evaluated verdict), `effectiveVerdict` (`override?.verdict ?? verdict`), `evaluationMode` (`deterministic | semantic | manual_off_video`), `evidenceRefs` (server-resolved stored evidence items with quotes and `startMs`/`endMs`, or empty array for video-wide/off-video findings), `suggestedFix` (visibly separate from observed evidence), `uncertaintyReasons`, `conflictNotice`, and `override` metadata.
- `summary` is computed server-side from effective verdicts (`totalRequirements`, `applicableCount`, `satisfiedCount`, `failedCount`, `uncertainCount`, `notApplicableCount`, `mandatoryUnresolvedCount`, `overriddenCount`, `scorePercentage` or `null` when `applicableCount === 0`, and `requiresHumanReview`).

### `POST /api/v1/runs/:id/assess`
Idempotently queues or retries the Stage 6 `assess_requirements` worker job (`retake-assess-requirements`) for a `ready` run (`202`, `{ run, jobs, evidenceCounts }`, or `409 RUN_NOT_READY`). Requires CSRF token and `Idempotency-Key` support.

### `PATCH /api/v1/findings/:id/override`
Records a reviewer verdict override (`{ verdict: 'satisfied' | 'failed' | 'uncertain' | 'not_applicable', reason }`) on a finding while preserving its original evaluated `verdict` (`200`, `{ finding, summary }`, `400`/`422` on invalid/empty/unsafe reason, `404` on cross-workspace access). Requires CSRF token and `Idempotency-Key` support; records a `finding.overridden` audit event and recomputes server summary counts.

---

## Stage 7 Endpoints

### `GET /api/v1/runs/:id/review`
Returns the unified review payload for `/campaigns/:campaignId/videos/:videoId/review` scoped to the session workspace (`200` or `404`):
- `{ run, video, summary, findings, markers, markerGroups, wholeVideoFindingIds, evidenceSummary }`
- `markers`: chronological finding evidence markers with `positionPercent` (`100 * startMs / durationMs` for positive finite duration, supporting `startMs = 0` and separate markers for repeated appearances).
- `markerGroups`: crowded markers within `2.5%` grouped with `highestVerdict`, `markerCount`, and `findingIds`.
- `wholeVideoFindingIds`: finding IDs with no timed `evidenceRefs` (file-level metadata, off-video rules, or absent cues).

## Stage 8 notes

- GET /api/v1/videos/:id/notes?runId=... returns an array of cut-wide manual notes and run-specific linked notes. POST to the same path with {runId, seed:true} materializes missing AI suggestions once per finding and returns the array. Dismissal leaves a tombstone.
- POST /api/v1/videos/:id/notes accepts {clientId, runId, findingId?, body, startMs, endMs}. Use a UUID clientId per submission and reuse it for retries. Null start and end means whole video. End requires a strictly earlier start. Creation returns 201 {id}. Manual notes start internal and unselected.
- PATCH /api/v1/notes/:id accepts expectedRevision and changed body, startMs, endMs, visibility (internal or creator_facing), selectedForDraft or resolved. DELETE requires expectedRevision in JSON. Both return {id}. A stale revision returns 409. Internal and resolved notes cannot remain selected.

## Stage 9 email

- GET /api/v1/runs/:id/drafts returns the current user's latest draft, stale flag, conflict count, approval eligibility, provider availability, mode and sender. No credentials are returned.
- POST /api/v1/runs/:id/drafts accepts {expectedRevision, selected: [{id,revision}], tone, approval, excludeDisputes, writer}. Use revision zero for the first draft, friendly or direct for tone and template or groq for writer. Supply Idempotency-Key. Approval needs an empty selection and cleared review. Returns 201 {revision}.
- PATCH /api/v1/drafts/:id accepts {expectedRevision, recipient, subject, body} and returns {revision}. An empty recipient is permitted until confirmation.
- GET /api/v1/integrations/gmail/start?runId=... redirects to Google. GET /api/v1/integrations/gmail/callback consumes single-use session state and redirects to review. DELETE /api/v1/integrations/gmail disconnects with CSRF protection.
- POST /api/v1/drafts/:id/send requires {expectedRevision, recipient, sender, confirmed:true}. Status is sending, simulated, sent, failed or unknown. The draft revision is atomically claimed before contacting Gmail. Repeating it cannot submit twice. An interrupted claim older than two minutes becomes unknown on read. Check Sent before explicitly creating a new revision. A changed review invalidates sending.

Draft selections also accept finding:<findingId> with revision equal to the finding updatedAt timestamp in integer milliseconds. The API resolves the finding within the run at generation and send time. Passed, inapplicable, unreviewed conflicts, stale versions and unknown IDs are rejected. The server uses the original suggested fix or requirement and formats uncertain items as questions.

## Campaign deletion

DELETE /api/v1/campaigns/:id requires the campaign owner session and CSRF token. Returns 204 after the database transaction commits, 404 for missing or inaccessible campaigns, 403 for invalid CSRF and 409 for active jobs, pending provider cleanup or an email being sent. A MongoDB replica set is required. Private file deletion is retried separately after commit.
