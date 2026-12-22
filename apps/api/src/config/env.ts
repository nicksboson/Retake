import {mailSettings} from '../modules/gmail';
import type { AuthMode } from '@retake/contracts';
import {
  BRIEF_MAX_CHARS,
  BRIEF_MAX_FILE_BYTES,
  BRIEF_MAX_PAGES,
  FREE_TIER_ANALYSIS_LIMIT,
  PRO_PLAN_AMOUNT_SUBUNITS,
  PRO_PLAN_CURRENCY,
  PRO_TIER_ANALYSIS_LIMIT,
  VIDEO_MAX_DURATION_MS,
  VIDEO_MAX_FILE_BYTES,
} from '@retake/contracts';
import { assertAuthConfigurationSafe, resolveLocalStorageDir } from '@retake/domain';
import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  PUBLIC_ORIGIN: z.string().url().default('http://localhost:5173'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/retake?replicaSet=rs0'),
  REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
  BULLMQ_PREFIX: z.string().min(1).default('bull'),
  EXTRACTION_QUEUE_MODE: z.enum(['bullmq', 'inline']).default('bullmq'),
  GROQ_MODEL_ID: z.string().min(1).default('openai/gpt-oss-120b'),
  WHISPER_MODEL_ID: z.string().min(1).default('whisper-large-v3'),
  GEMINI_MODEL_ID: z.string().min(1).default('gemini-helium'),
  GROQ_MAX_RETRIES: z.coerce.number().int().min(0).max(5).default(2),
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
  VIDEO_UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  VIDEO_PLAYBACK_URL_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  SPEECH_ALIGNMENT_TOLERANCE_MS: z.coerce.number().int().min(0).max(15_000).default(2500),
  AUTH_MODE: z.enum(['dev', 'oidc', 'clerk']).default('dev'),
  CLERK_PUBLISHABLE_KEY: z.string().optional(),
  CLERK_SECRET_KEY: z.string().optional(),
  CLERK_WEBHOOK_SIGNING_SECRET: z.string().optional(),
  SESSION_COOKIE_NAME: z.string().min(1).default('retake_sid'),
  SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(24),
  DEV_USER_SUBJECT: z.string().min(1).default('dev_reviewer_01'),
  DEV_USER_NAME: z.string().min(1).default('Agency Reviewer (Dev)'),
  DEV_WORKSPACE_NAME: z.string().min(1).default('Default Agency Workspace'),
  FREE_ANALYSIS_LIMIT: z.coerce.number().int().positive().default(FREE_TIER_ANALYSIS_LIMIT),
  PRO_ANALYSIS_LIMIT: z.coerce.number().int().positive().default(PRO_TIER_ANALYSIS_LIMIT),
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_PRO_CURRENCY: z.string().min(1).default(PRO_PLAN_CURRENCY),
  RAZORPAY_PRO_AMOUNT_SUBUNITS: z.coerce.number().int().positive().default(PRO_PLAN_AMOUNT_SUBUNITS),
  BRIEF_MAX_FILE_BYTES: z.coerce.number().int().positive().default(BRIEF_MAX_FILE_BYTES),
  BRIEF_MAX_PAGES: z.coerce.number().int().positive().default(BRIEF_MAX_PAGES),
  BRIEF_MAX_CHARS: z.coerce.number().int().positive().default(BRIEF_MAX_CHARS),
  BRIEF_PARSE_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  STAGED_UPLOAD_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  RATE_LIMIT_MAX: z.coerce.number().int().positive().default(300),
  SERVE_WEB_DIST: z.enum(['true', 'false']).optional(),
});

export interface AppConfig {
  mail: ReturnType<typeof mailSettings>;
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  publicOrigin: string;
  corsOrigins: string[];
  mongodbUri: string;
  redisUrl: string;
  bullmqPrefix: string;
  extractionQueueMode: 'bullmq' | 'inline';
  groqModelId: string;
  whisperModelId: string;
  geminiModelId: string;
  groqMaxRetries: number;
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
  videoUploadUrlTtlSeconds: number;
  videoPlaybackUrlTtlSeconds: number;
  speechAlignmentToleranceMs: number;
  authMode: AuthMode;
  clerkPublishableKey: string | undefined;
  clerkSecretKey: string | undefined;
  clerkWebhookSigningSecret: string | undefined;
  sessionCookieName: string;
  sessionTtlHours: number;
  devUserSubject: string;
  devUserName: string;
  devWorkspaceName: string;
  freeAnalysisLimit: number;
  proAnalysisLimit: number;
  razorpayKeyId: string | undefined;
  razorpayKeySecret: string | undefined;
  razorpayWebhookSecret: string | undefined;
  razorpayProCurrency: string;
  razorpayProAmountSubunits: number;
  briefMaxFileBytes: number;
  briefMaxPages: number;
  briefMaxChars: number;
  briefParseTimeoutMs: number;
  stagedUploadTtlMinutes: number;
  rateLimitMax: number;
  serveWebDist: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const parsed = EnvSchema.parse(env);

  assertAuthConfigurationSafe({
    nodeEnv: parsed.NODE_ENV,
    authMode: parsed.AUTH_MODE,
  });

  const corsOrigins = parsed.CORS_ORIGIN.split(',')
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);

  if (corsOrigins.includes('*')) {
    throw new Error('SECURITY ERROR: CORS_ORIGIN must list explicit origins, never "*".');
  }

  return {
    nodeEnv: parsed.NODE_ENV,
    port: parsed.PORT,
    mail: mailSettings(env,parsed.NODE_ENV),
    publicOrigin: parsed.PUBLIC_ORIGIN,
    corsOrigins,
    mongodbUri: parsed.MONGODB_URI,
    redisUrl: parsed.REDIS_URL,
    bullmqPrefix: parsed.BULLMQ_PREFIX,
    extractionQueueMode: parsed.EXTRACTION_QUEUE_MODE,
    groqModelId: parsed.GROQ_MODEL_ID,
    whisperModelId: parsed.WHISPER_MODEL_ID,
    geminiModelId: parsed.GEMINI_MODEL_ID,
    groqMaxRetries: parsed.GROQ_MAX_RETRIES,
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
    videoUploadUrlTtlSeconds: parsed.VIDEO_UPLOAD_URL_TTL_SECONDS,
    videoPlaybackUrlTtlSeconds: parsed.VIDEO_PLAYBACK_URL_TTL_SECONDS,
    speechAlignmentToleranceMs: parsed.SPEECH_ALIGNMENT_TOLERANCE_MS,
    authMode: parsed.AUTH_MODE,
    clerkPublishableKey: parsed.CLERK_PUBLISHABLE_KEY || env['VITE_CLERK_PUBLISHABLE_KEY'],
    clerkSecretKey: parsed.CLERK_SECRET_KEY,
    clerkWebhookSigningSecret: parsed.CLERK_WEBHOOK_SIGNING_SECRET,
    sessionCookieName: parsed.SESSION_COOKIE_NAME,
    sessionTtlHours: parsed.SESSION_TTL_HOURS,
    devUserSubject: parsed.DEV_USER_SUBJECT,
    devUserName: parsed.DEV_USER_NAME,
    devWorkspaceName: parsed.DEV_WORKSPACE_NAME,
    freeAnalysisLimit: parsed.FREE_ANALYSIS_LIMIT,
    proAnalysisLimit: parsed.PRO_ANALYSIS_LIMIT,
    razorpayKeyId: parsed.RAZORPAY_KEY_ID,
    razorpayKeySecret: parsed.RAZORPAY_KEY_SECRET,
    razorpayWebhookSecret: parsed.RAZORPAY_WEBHOOK_SECRET,
    razorpayProCurrency: parsed.RAZORPAY_PRO_CURRENCY.toUpperCase(),
    razorpayProAmountSubunits: parsed.RAZORPAY_PRO_AMOUNT_SUBUNITS,
    briefMaxFileBytes: parsed.BRIEF_MAX_FILE_BYTES,
    briefMaxPages: parsed.BRIEF_MAX_PAGES,
    briefMaxChars: parsed.BRIEF_MAX_CHARS,
    briefParseTimeoutMs: parsed.BRIEF_PARSE_TIMEOUT_MS,
    stagedUploadTtlMinutes: parsed.STAGED_UPLOAD_TTL_MINUTES,
    rateLimitMax: parsed.RATE_LIMIT_MAX,
    serveWebDist: parsed.SERVE_WEB_DIST === 'true' || parsed.NODE_ENV === 'production',
  };
}
