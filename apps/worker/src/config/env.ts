import { VIDEO_MAX_DURATION_MS, VIDEO_MAX_FILE_BYTES } from '@retake/contracts';
import { resolveLocalStorageDir } from '@retake/domain';
import { z } from 'zod';

const WorkerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/retake?replicaSet=rs0'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  BULLMQ_PREFIX: z.string().min(1).default('bull'),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(20).default(2),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_DIR: z.string().min(1).optional(),
  STORAGE_SIGNING_SECRET: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.enum(['true', 'false']).default('true'),
  VIDEO_MAX_FILE_BYTES: z.coerce.number().int().positive().default(VIDEO_MAX_FILE_BYTES),
  VIDEO_MAX_DURATION_MS: z.coerce.number().int().positive().default(VIDEO_MAX_DURATION_MS),
  FFPROBE_PATH: z.string().min(1).default('ffprobe'),
  FFPROBE_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
  FFMPEG_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  MEDIA_AUDIO_CHUNK_SECONDS: z.coerce.number().int().min(30).max(900).default(300),
  MEDIA_AUDIO_CHUNK_OVERLAP_SECONDS: z.coerce.number().int().min(0).max(15).default(3),
  GROQ_MAX_AUDIO_BYTES: z.coerce.number().int().positive().default(24 * 1024 * 1024),
  SPEECH_ALIGNMENT_TOLERANCE_MS: z.coerce.number().int().min(0).max(15_000).default(2500),
  GROQ_API_KEY: z.string().optional().default(''),
  GROQ_MODEL_ID: z.string().min(1).default('openai/gpt-oss-120b'),
  WHISPER_MODEL_ID: z.string().min(1).default('whisper-large-v3'),
  WHISPER_TIMEOUT_MS: z.coerce.number().int().positive().default(60_000),
  GROQ_TIMEOUT_MS: z.coerce.number().int().positive().default(45_000),
  GROQ_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
  EXTRACTION_CHUNK_CHARS: z.coerce.number().int().min(1000).max(30_000).default(8_000),
  EXTRACTION_MAX_REQUIREMENTS: z.coerce.number().int().min(10).max(200).default(200),
  GEMINI_API_KEY: z.string().optional().default(''),
  GEMINI_MODEL_ID: z.string().min(1).default('gemini-helium'),
  GEMINI_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
  GEMINI_FILE_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(2_000),
  GEMINI_FILE_READY_TIMEOUT_MS: z.coerce.number().int().positive().default(120_000),
});

export interface WorkerConfig {
  nodeEnv: 'development' | 'test' | 'production';
  mongodbUri: string;
  redisUrl: string;
  bullmqPrefix: string;
  workerConcurrency: number;
  storageDriver: 'local' | 's3';
  localStorageDir: string;
  storageSigningSecret: string | undefined;
  s3Endpoint: string | undefined;
  s3Region: string;
  s3Bucket: string | undefined;
  s3AccessKey: string | undefined;
  s3SecretKey: string | undefined;
  s3ForcePathStyle: boolean;
  videoMaxFileBytes: number;
  videoMaxDurationMs: number;
  ffprobePath: string;
  ffprobeTimeoutMs: number;
  ffmpegPath: string;
  ffmpegTimeoutMs: number;
  mediaAudioChunkSeconds: number;
  mediaAudioChunkOverlapSeconds: number;
  groqMaxAudioBytes: number;
  speechAlignmentToleranceMs: number;
  groqApiKey: string;
  groqModelId: string;
  whisperModelId: string;
  whisperTimeoutMs: number;
  groqTimeoutMs: number;
  groqMaxRetries: number;
  extractionChunkChars: number;
  extractionMaxRequirements: number;
  geminiApiKey: string;
  geminiModelId: string;
  geminiTimeoutMs: number;
  geminiFilePollIntervalMs: number;
  geminiFileReadyTimeoutMs: number;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = WorkerEnvSchema.parse(env);
  return {
    nodeEnv: parsed.NODE_ENV,
    mongodbUri: parsed.MONGODB_URI,
    redisUrl: parsed.REDIS_URL,
    bullmqPrefix: parsed.BULLMQ_PREFIX,
    workerConcurrency: parsed.WORKER_CONCURRENCY,
    storageDriver: parsed.STORAGE_DRIVER,
    localStorageDir: resolveLocalStorageDir(parsed.LOCAL_STORAGE_DIR),
    storageSigningSecret: parsed.STORAGE_SIGNING_SECRET,
    s3Endpoint: parsed.S3_ENDPOINT,
    s3Region: parsed.S3_REGION,
    s3Bucket: parsed.S3_BUCKET,
    s3AccessKey: parsed.S3_ACCESS_KEY,
    s3SecretKey: parsed.S3_SECRET_KEY,
    s3ForcePathStyle: parsed.S3_FORCE_PATH_STYLE === 'true',
    videoMaxFileBytes: parsed.VIDEO_MAX_FILE_BYTES,
    videoMaxDurationMs: parsed.VIDEO_MAX_DURATION_MS,
    ffprobePath: parsed.FFPROBE_PATH,
    ffprobeTimeoutMs: parsed.FFPROBE_TIMEOUT_MS,
    ffmpegPath: parsed.FFMPEG_PATH,
    ffmpegTimeoutMs: parsed.FFMPEG_TIMEOUT_MS,
    mediaAudioChunkSeconds: parsed.MEDIA_AUDIO_CHUNK_SECONDS,
    mediaAudioChunkOverlapSeconds: parsed.MEDIA_AUDIO_CHUNK_OVERLAP_SECONDS,
    groqMaxAudioBytes: parsed.GROQ_MAX_AUDIO_BYTES,
    speechAlignmentToleranceMs: parsed.SPEECH_ALIGNMENT_TOLERANCE_MS,
    groqApiKey: parsed.GROQ_API_KEY.trim(),
    groqModelId: parsed.GROQ_MODEL_ID,
    whisperModelId: parsed.WHISPER_MODEL_ID,
    whisperTimeoutMs: parsed.WHISPER_TIMEOUT_MS,
    groqTimeoutMs: parsed.GROQ_TIMEOUT_MS,
    groqMaxRetries: parsed.GROQ_MAX_RETRIES,
    extractionChunkChars: parsed.EXTRACTION_CHUNK_CHARS,
    extractionMaxRequirements: parsed.EXTRACTION_MAX_REQUIREMENTS,
    geminiApiKey: parsed.GEMINI_API_KEY.trim(),
    geminiModelId: parsed.GEMINI_MODEL_ID,
    geminiTimeoutMs: parsed.GEMINI_TIMEOUT_MS,
    geminiFilePollIntervalMs: parsed.GEMINI_FILE_POLL_INTERVAL_MS,
    geminiFileReadyTimeoutMs: parsed.GEMINI_FILE_READY_TIMEOUT_MS,
  };
}
