import crypto from 'node:crypto';

export type IdPrefix =
  | 'usr'
  | 'ws'
  | 'mem'
  | 'ses'
  | 'cmp'
  | 'brf'
  | 'rqt'
  | 'cnf'
  | 'vid'
  | 'run'
  | 'obs'
  | 'seg'
  | 'evd'
  | 'fnd'
  | 'job'
  | 'stg'
  | 'aud'
  | 'idem'
  | 'req'
  | 'ord'
  | 'mig';

export function createId(prefix: IdPrefix): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '')}`;
}

export function hashSha256(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function createOpaqueToken(byteLength = 32): string {
  return crypto.randomBytes(byteLength).toString('base64url');
}
