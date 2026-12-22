# Retake

Creative review workspace for influencer marketing agencies.

Currently implemented:
- **Stage 1 — Capture the campaign brief**: Upload/paste brief ingestion, server-side PDF/DOCX/TXT extraction and validation, private storage, and persistent draft brief revisions.
- **Stage 2 — Extract and confirm the ad requirements**: BullMQ + Redis worker with Groq (`openai/gpt-oss-120b`) strict JSON-Schema extraction, chunking/dedup, quote verification, conflict detection, side-by-side editable checklist (add, edit, split, reorder, remove), optimistic revision locking, and immutable snapshot confirmation.
- **Stage 3 — Upload the creator video**: Scoped `init` + direct private storage upload (S3/RustFS or signed local streaming), client progress/cancel/retry, worker `complete` verification (size, SHA-256, FFprobe metadata, H.264/VP9/AV1 MP4 with optional AAC/Opus/MP3 audio & duration caps, silent MP4 support), uncropped portrait/landscape/square playback with HTTP `206` byte-range streaming & signed URL renewal, double-completion single-version guard, and `AnalysisRun` creation bound to confirmed briefs.
- **Stage 4 — Run independent video and speech analysis**: Parallel `analyze_video` (Gemini Files API + `gemini-helium` structured visual/audio/OCR observations with `AbortSignal` timeouts and cleanup) and `transcribe_audio` (FFmpeg 16 kHz mono WAV extraction, stream-offset & overlapping-chunk timestamp rebasing, digital silence & `no_audio` differentiation, and Groq `whisper-large-v3` word/segment transcription), partial failure retention, selective failed-step retry, explicit proceed-with-uncertain-checks flow, and cancellation.
- **Stage 5 — Present Gemini’s results and reconcile the transcript**: Like-modality spoken speech reconciliation (`gemini_audio` vs `whisper` within `SPEECH_ALIGNMENT_TOLERANCE_MS`), strict timing bounds (`MAX_MINOR_CLAMP_MS = 500`) with single corrective Gemini re-request + valid-item salvage (`incompleteEvidenceWarnings`), cursor-paginated/filtered `GET /api/v1/runs/:id/evidence`, persistent `POST /api/v1/runs/:id/conflicts/:conflictId/resolve`, automatic transition from Stage 4 `ready` into `/campaigns/:id/videos/:videoId/review`, Overview/Visuals/Speech/Conflicts explorer tabs, and click-to-seek `<video>` synchronization.
- **Stage 6 — Assess each confirmed requirement**: Deterministic FFprobe metadata rules (`durationMs`, orientation, audio stream) evaluated strictly in code (`< 45000` fails at `45000`), off-video metadata marked unverifiable, Groq GPT OSS (`openai/gpt-oss-120b`) semantic assessment over whole-video or chunk-aggregated evidence citing only stored `evidenceId`s (no model-generated timestamps), single subset retry on omitted requirements, server-enforced verdicts (`satisfied`, `failed`, `uncertain`, `not_applicable`), and `GET /api/v1/runs/:id/findings` + `PATCH /api/v1/findings/:id/override` preserving original AI verdicts alongside reviewer overrides.
- **Stage 7 — Display the timestamped JSON in the review player**: Stable review payload (`GET /api/v1/runs/:id/review`) with server-computed timeline markers (`100 * startMs / durationMs`) and crowded marker grouping, custom accessible `ReviewVideoPlayer` (scrubber, play/pause, elapsed/duration clock, volume/mute, speed `0.5×`–`2×`, fullscreen, native controls fallback), keyboard seek (`ArrowLeft`/`ArrowRight`/`Home`/`End`), active-interval card highlighting without scroll hijacking, `All` / `Needs attention` / `Passed` / `Manual` / `Not applicable` filters, `Whole video` grouping for untimed items, and URL query persistence (`tab`, `filter`, `finding`) without storing signed playback URLs.

- **Stage 8** adds timestamped reviewer notes, AI suggestions, independent visibility, resolution, and draft selection.
- **Stage 9** adds a private review summary, editable email, optional Groq drafting, a local mail sink and opt-in Gmail sending.

## Brief to requirements

Choosing or dropping a supported document starts processing automatically. If the title is blank, the file name supplies it. Only upload material you are authorized to share with Groq. Select Review text first before choosing the file to inspect, edit or save locally without AI extraction. Pasted briefs start extraction via Extract requirements.

The processing view covers document reading, extraction and checklist formatting. When the saved job completes, review each card, edit or delete it, or add a requirement. Include timing in the description when relevant. Open More options for source links and ordering. Save changes or confirm to continue. If extraction fails, retry or use manual entry without re-uploading.

## Review and email

For a draft from findings, go to Assessment, choose Needs attention, check individual findings or Select all needing attention, then choose Draft email. Conflicting verdicts require a reviewer decision. Uncertain items become questions. This shortcut uses the original findings and leaves private notes untouched. Edit To, Subject and Body and save edits. Copy email uses the visible edits. Open in Gmail transfers the displayed fields through a compose URL after confirmation, so browser history may contain the email. Review the sending account and send in Gmail. Direct API sending uses the separate setup below.

The root npm run dev command builds the shared contracts and domain before starting the API, worker and web app. Open a completed review, press N to pause or choose Add note. New notes are internal. Make a note creator-facing and check Include in draft. Review the included items under Generate summary & email. The local template needs no AI credentials. With GROQ_API_KEY set, opt in to share only the campaign title, creator name, tone and selected correction groups. Timing comes from the stored cut. Resolve disputed findings or leave them out. Save edits before reviewing the exact recipient and message.

MAIL_MODE defaults to sink in development and disabled in production. The sink stores MIME in MongoDB localmails and never sends it. Tests force sink. Choose disabled to save and copy without simulation. The sink stores private content, so restrict database access and remove test data according to your retention policy. Regeneration replaces the current preview. After an unknown outcome, check Gmail Sent before creating another revision.

### Gmail setup for an authorized account

1. Enable Gmail API and create a Google web OAuth client. Add the exact GMAIL_REDIRECT_URI from .env.example to authorized redirects. Its origin must match PUBLIC_ORIGIN. Use HTTPS outside localhost. Configure the consent screen and allowed test users. Public distribution may require verification of the gmail.send scope. See [Google OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) and [Gmail sending](https://developers.google.com/workspace/gmail/api/guides/sending).
2. Provide GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET and a server-only GMAIL_TOKEN_KEY containing 32 random bytes encoded as base64. Back up the key separately. Reconnect after key rotation. Connect Gmail from the draft dialog. Only send access plus OpenID and email identity are requested. Disconnect removes the local token and requests Google revocation.
3. Only enable MAIL_MODE=live for an intentional send. Development additionally requires GMAIL_TEST_RECIPIENT matching the approved address exactly. DEMO_MODE=true blocks live mode. Do not expose dev identity or connect personal accounts on a shared dev server. In live mode verify the sender, recipient, subject and body, then confirm separately. Gmail acceptance does not prove recipient delivery.

### Browser regression

After npm run build, run npm run test:e2e with Edge installed (or set BROWSER_CHANNEL to chrome). The test uses port 43117 on loopback, a disposable MongoDB replica set, FFmpeg, fixture providers, a generated portrait cut and local sink. It covers desktop and 360px playback review, notes, draft edits, refresh, confirmation and simulated delivery. Run npm run test:all separately for the full Jest suite.

## Prerequisites

- **Node.js** `>= 22.0.0` (tested on `v24.22.1`) and **npm** `>= 10.0.0`
- **FFmpeg / FFprobe** (`ffmpeg` and `ffprobe` on `PATH` or configured via `FFMPEG_PATH` / `FFPROBE_PATH`) for Stage 3 video probing and Stage 4 mono WAV audio extraction
- **Docker** (`docker-compose.yml` provides **MongoDB 8.0** `rs0` replica set, **Redis 7**, and **RustFS** S3-compatible object storage on `:9000` / `:9001`)
  - **Windows users**: Use Docker Desktop (Linux containers / WSL2 backend) so MongoDB replica set transactions, Redis BullMQ queues, and RustFS object storage run cleanly.
  - Note: Automated Jest integration tests (`npm run test:integration`) use `mongodb-memory-server` and deterministic provider/media fixtures without needing Docker or external network calls.

## Quick start (local development)

1. Install dependencies:

   ```bash
   npm install
   ```

2. Create your environment file from the sample and add your `GROQ_API_KEY` and `GEMINI_API_KEY`:

   ```bash
   copy .env.example .env
   ```

3. Start MongoDB (`rs0`), Redis, and RustFS S3 storage:

   ```bash
   docker compose up -d
   ```

4. Start the Express API (`:4000`), BullMQ worker, and Vite React app (`:5173`):

   ```bash
   npm run dev
   ```

   Open `http://localhost:5173/campaigns/new`.

## Environment variables

See [`.env.example`](.env.example):

- **Runtime & Origin**: `NODE_ENV`, `PORT`, `PUBLIC_ORIGIN`, `CORS_ORIGIN`
- **Database & Queue**: `MONGODB_URI`, `REDIS_URL`, `BULLMQ_PREFIX`, `EXTRACTION_QUEUE_MODE`, `WORKER_CONCURRENCY`
- **Private Storage**: `STORAGE_DRIVER` (`local` or `s3`), `LOCAL_STORAGE_DIR`, `STORAGE_SIGNING_SECRET`, `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_FORCE_PATH_STYLE`
- **Authentication & Session**: `AUTH_MODE` (`dev` in local/test; rejected if `NODE_ENV=production`), `SESSION_COOKIE_NAME`, `SESSION_TTL_HOURS`, `DEV_USER_SUBJECT`, `DEV_USER_NAME`, `DEV_WORKSPACE_NAME`
- **Brief Caps**: `BRIEF_MAX_FILE_BYTES`, `BRIEF_MAX_PAGES`, `BRIEF_MAX_CHARS`, `BRIEF_PARSE_TIMEOUT_MS`, `STAGED_UPLOAD_TTL_MINUTES`
- **Video Caps, FFmpeg & FFprobe**: `VIDEO_MAX_FILE_BYTES`, `VIDEO_MAX_DURATION_MS`, `VIDEO_UPLOAD_URL_TTL_SECONDS`, `VIDEO_PLAYBACK_URL_TTL_SECONDS`, `FFPROBE_PATH`, `FFPROBE_TIMEOUT_MS`, `FFMPEG_PATH`, `FFMPEG_TIMEOUT_MS`, `MEDIA_AUDIO_CHUNK_SECONDS`, `MEDIA_AUDIO_CHUNK_OVERLAP_SECONDS`, `GROQ_MAX_AUDIO_BYTES`, `SPEECH_ALIGNMENT_TOLERANCE_MS` (`2500` ms)
- **AI Provider Settings**: `GROQ_API_KEY`, `GROQ_MODEL_ID` (`openai/gpt-oss-120b`), `WHISPER_MODEL_ID` (`whisper-large-v3`), `WHISPER_TIMEOUT_MS`, `GROQ_TIMEOUT_MS`, `GROQ_MAX_RETRIES`, `EXTRACTION_CHUNK_CHARS`, `EXTRACTION_MAX_REQUIREMENTS`, `GEMINI_API_KEY`, `GEMINI_MODEL_ID` (`gemini-helium`), `GEMINI_TIMEOUT_MS`, `GEMINI_FILE_POLL_INTERVAL_MS`, `GEMINI_FILE_READY_TIMEOUT_MS`

## Workspace layout

```text
apps/
  api/          Express v1 API (config, middleware, auth, campaigns, briefs, videos, runs, jobs, local signed storage)
  worker/       BullMQ worker process (Groq GPT OSS extraction, FFprobe validation, Gemini video & FFmpeg + Whisper analysis, retries, cleanup)
  web/          React + Vite + Tailwind + Radix UI frontend
packages/
  contracts/    Shared Zod schemas, strict JSON Schema, and API DTOs
  domain/       Domain services, Mongoose models, extraction/video/evidence policies, parsers, private storage adapters
tests/
  fixtures/     Deterministic brief & synthetic MP4/FFprobe/FFmpeg fixtures
  unit/         Parser, validation, extraction-policy, video/evidence validation, Groq & FFmpeg unit tests
  integration/  Supertest + real MongoDB Stage 1–6 integration tests
  web/          React Testing Library + user-event + fake-timer UI tests
docs/
  progress.md       Stage-by-stage progress & decision log
  api-contract.md   Stage 1–7 REST API contract
```

## Scripts

- `npm run dev` — Run API, BullMQ worker, and Vite frontend concurrently
- `npm run typecheck` — Build shared packages and type-check all workspaces
- `npm run lint` — Run ESLint across the repository
- `npm test` — Run Jest unit and React UI tests
- `npm run test:integration` — Run Jest integration tests against real MongoDB
- `npm run test:all` — Run all Jest suites sequentially
- `npm run build` — Build all 5 workspace packages

## Delete a campaign

Choose the trash icon on the Campaigns page or Delete campaign on the detail page. Confirm the campaign title before deleting. Deletion is permanent. Wait for active jobs and outgoing messages to finish first. Use a MongoDB replica set as provided by Docker Compose. Private files are removed after commit with background retries. Existing audit records and mail already sent remain.
