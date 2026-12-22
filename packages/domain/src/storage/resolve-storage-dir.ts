import fsSync from 'node:fs';
import path from 'node:path';

/**
 * Walks up from `startDir` to locate the monorepo root (a package.json declaring `workspaces`).
 * Falls back to `path.resolve(startDir)` in standalone deployments.
 */
export function findWorkspaceRoot(startDir: string = process.cwd()): string {
  let current = path.resolve(startDir);
  for (let depth = 0; depth < 6; depth += 1) {
    const pkgPath = path.join(current, 'package.json');
    if (fsSync.existsSync(pkgPath)) {
      try {
        const parsed = JSON.parse(fsSync.readFileSync(pkgPath, 'utf8')) as {
          workspaces?: unknown;
        };
        if (parsed.workspaces) {
          return current;
        }
      } catch {
        // Ignore invalid package.json and continue walking up.
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return path.resolve(startDir);
}

/**
 * Resolves `LOCAL_STORAGE_DIR` relative to the monorepo root so separate workspace
 * processes (`apps/api` and `apps/worker`) share one private storage directory.
 */
export function resolveLocalStorageDir(
  configuredDir?: string,
  startDir: string = process.cwd()
): string {
  const trimmed = configuredDir?.trim();
  if (!trimmed) {
    return path.join(findWorkspaceRoot(startDir), '.data', 'storage');
  }
  if (path.isAbsolute(trimmed)) {
    return path.resolve(trimmed);
  }
  return path.resolve(findWorkspaceRoot(startDir), trimmed);
}
