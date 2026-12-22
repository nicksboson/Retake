import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { OAuth2Client, CodeChallengeMethod } from 'google-auth-library';
import nodemailer from 'nodemailer';
import { z } from 'zod';
import { emailHtml, address, type Message } from '@retake/contracts';
import {
  AppError,
  GmailModel,
  OAuthModel,
  SinkModel,
  type AuthenticatedContext,
} from '@retake/domain';
import type { AppConfig } from '../config/env';

export function mailSettings(env: NodeJS.ProcessEnv, node: string) {
  const mode =
    node === 'test'
      ? 'sink'
      : z
          .enum(['disabled', 'sink', 'live'])
          .parse(env.MAIL_MODE || (node === 'production' ? 'disabled' : 'sink'));
  const configured = !!(
    env.GMAIL_CLIENT_ID &&
    env.GMAIL_CLIENT_SECRET &&
    env.GMAIL_REDIRECT_URI &&
    env.GMAIL_TOKEN_KEY
  );
  if (configured) {
    const url = new URL(env.GMAIL_REDIRECT_URI!);
    if (
      Buffer.from(env.GMAIL_TOKEN_KEY!, 'base64').length !== 32 ||
      url.pathname !== '/api/v1/integrations/gmail/callback' ||
      url.origin !== (env.PUBLIC_ORIGIN || 'http://localhost:5173') ||
      (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname))
    )
      throw Error('Invalid Gmail redirect origin or encryption key');
  }
  if (
    mode === 'live' &&
    (!configured ||
      env.DEMO_MODE === 'true' ||
      (node !== 'production' && !address.safeParse(env.GMAIL_TEST_RECIPIENT).success))
  )
    throw Error('Live mail needs Gmail configuration and an allowed development recipient');
  return {
    mode,
    configured,
    clientId: env.GMAIL_CLIENT_ID || '',
    secret: env.GMAIL_CLIENT_SECRET || '',
    redirect: env.GMAIL_REDIRECT_URI || '',
    key: env.GMAIL_TOKEN_KEY || '',
    allowed: env.GMAIL_TEST_RECIPIENT || '',
    groq: node === 'test' ? '' : env.GROQ_API_KEY || '',
  };
}
type Owner = { userId: string; workspaceId: string };
export const owner = ({ userId, workspaceId }: Owner) => ({ userId, workspaceId });
type Settings = AppConfig['mail'];
const scope = 'https://www.googleapis.com/auth/gmail.send';
function google(c: Settings) {
  if (!c.configured) throw AppError.forbidden('Gmail is not configured.');
  return new OAuth2Client(c.clientId, c.secret, c.redirect);
}
const aad = (a: Owner) => Buffer.from(JSON.stringify(owner(a)));
function seal(c: Settings, a: Owner, token: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(c.key, 'base64'), iv);
  cipher.setAAD(aad(a));
  const body = Buffer.concat([cipher.update(token), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}
function unseal(c: Settings, a: Owner, value: string) {
  const b = Buffer.from(value, 'base64');
  const cipher = createDecipheriv('aes-256-gcm', Buffer.from(c.key, 'base64'), b.subarray(0, 12));
  cipher.setAAD(aad(a));
  cipher.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString();
}
export async function start(c: Settings, a: AuthenticatedContext, runId: string) {
  const client = google(c),
    state = randomBytes(32).toString('base64url');
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  await OAuthModel.create({
    ...owner(a),
    _id: state,
    sessionId: a.sessionId,
    runId,
    verifier: codeVerifier,
    expiresAt: new Date(Date.now() + 600000),
  });
  return client.generateAuthUrl({
    access_type: 'offline',
    prompt: 'consent',
    scope: [scope, 'openid', 'email'],
    state,
    code_challenge: codeChallenge!,
    code_challenge_method: CodeChallengeMethod.S256,
  });
}
export async function callback(c: Settings, a: AuthenticatedContext, query: unknown) {
  const q = z.object({ state: z.string(), code: z.string().optional() }).parse(query);
  const intent = await OAuthModel.findOneAndDelete({
    ...owner(a),
    sessionId: a.sessionId,
    _id: q.state,
    expiresAt: { $gt: new Date() },
  });
  if (!intent) throw AppError.forbidden('Expired or incorrect Gmail connection request.');
  try {
    if (!q.code) throw Error();
    const client = google(c);
    const { tokens } = await client.getToken({ code: q.code, codeVerifier: intent.verifier! });
    if (!tokens.refresh_token || !tokens.id_token || !tokens.scope?.split(' ').includes(scope))
      throw Error();
    const profile = (
      await client.verifyIdToken({ idToken: tokens.id_token, audience: c.clientId })
    ).getPayload();
    if (!profile?.email_verified) throw Error();
    await GmailModel.findOneAndUpdate(
      owner(a),
      {
        $set: { email: address.parse(profile.email), encrypted: seal(c, a, tokens.refresh_token) },
      },
      { upsert: true },
    );
    return { runId: intent.runId!, ok: true };
  } catch {
    return { runId: intent.runId!, ok: false };
  }
}
export async function disconnect(c: Settings, a: Owner) {
  const old = await GmailModel.findOneAndDelete(owner(a));
  if (old)
    try {
      await google(c).revokeToken(unseal(c, a, old.encrypted));
    } catch {
      throw AppError.badRequest(
        'VALIDATION_ERROR',
        'Disconnected locally. Revoke Retake in your Google account as well.',
      );
    }
}
export async function account(c: Settings, a: Owner) {
  const connection = await GmailModel.findOne(owner(a));
  return {
    mode: c.mode,
    configured: c.configured,
    connected: !!connection,
    sender: c.mode === 'sink' ? 'reviewer@retake.invalid' : (connection?.email ?? ''),
    ai: !!c.groq,
  };
}
export async function compose(m: Message, sender: string) {
  const result = await nodemailer
    .createTransport({ streamTransport: true, buffer: true, newline: 'windows' })
    .sendMail({
      from: address.parse(sender),
      to: address.parse(m.recipient),
      subject: m.subject,
      text: m.body,
      html: emailHtml(m.body),
      textEncoding: 'base64',
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  if (!Buffer.isBuffer(result.message)) throw Error('Expected MIME buffer');
  return result.message.toString('base64url');
}
export async function deliver(c: Settings, a: Owner, m: Message, sender: string, id: string) {
  const raw = await compose(m, sender);
  if (c.mode === 'sink') {
    await SinkModel.create({ ...owner(a), _id: id, raw });
    return { status: 'simulated', messageId: id };
  }
  if (c.mode !== 'live' || (c.allowed && m.recipient !== c.allowed)) return { status: 'failed' };
  const record = await GmailModel.findOne({ ...owner(a), email: sender });
  if (!record) return { status: 'failed' };
  const client = google(c);
  client.setCredentials({ refresh_token: unseal(c, a, record.encrypted) });
  const { token } = await client.getAccessToken();
  if (!token) return { status: 'failed' };
  return submitGmail(raw, token);
}
export async function submitGmail(raw: string, token: string) {
  try {
    const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(25000),
      redirect: 'error',
    });
    if (res.status >= 400 && res.status < 500 && res.status !== 408) return { status: 'failed' };
    if (!res.ok) return { status: 'unknown' };
    const { id } = z.object({ id: z.string().min(1) }).parse(await res.json());
    return { status: 'sent', messageId: id };
  } catch {
    return { status: 'unknown' };
  }
}
