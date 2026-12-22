import path from 'node:path';
import { loadConfig } from '@retake/api/config/env';
import { resolveLocalStorageDir } from '@retake/domain';

describe('auth & security configuration', () => {
  it('rejects AUTH_MODE=dev when NODE_ENV=production', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'production',
        AUTH_MODE: 'dev',
        MONGODB_URI: 'mongodb://127.0.0.1:27017/retake',
      })
    ).toThrow(/AUTH_MODE=dev is forbidden/);
  });

  it('rejects wildcard CORS_ORIGIN', () => {
    expect(() =>
      loadConfig({
        NODE_ENV: 'development',
        AUTH_MODE: 'dev',
        CORS_ORIGIN: '*',
      })
    ).toThrow(/CORS_ORIGIN must list explicit origins/);
  });

  it('resolves omitted or relative LOCAL_STORAGE_DIR to one shared monorepo directory across api and worker', () => {
    const repoRoot = path.resolve(process.cwd());
    const apiDir = path.join(repoRoot, 'apps', 'api');
    const workerDir = path.join(repoRoot, 'apps', 'worker');

    expect(resolveLocalStorageDir(undefined, apiDir)).toBe(
      path.join(repoRoot, '.data', 'storage')
    );
    expect(resolveLocalStorageDir(undefined, workerDir)).toBe(
      path.join(repoRoot, '.data', 'storage')
    );
    expect(resolveLocalStorageDir('./.data/storage', apiDir)).toBe(
      resolveLocalStorageDir('./.data/storage', workerDir)
    );

    const customAbs = path.resolve(repoRoot, 'tmp-custom-storage');
    expect(resolveLocalStorageDir(customAbs, workerDir)).toBe(customAbs);
  });
});
