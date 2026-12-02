import { relative, resolve, sep } from 'node:path';

export class PathEscapeError extends Error {
  constructor(relativePath: string) {
    super(`Path escapes the workspace: ${relativePath}`);
    this.name = 'PathEscapeError';
  }
}

/** Resolve a workspace-relative path and refuse `..` escapes. */
export function resolveInside(root: string, relativePath: string): string {
  const base = resolve(root);
  const target = resolve(base, relativePath);
  if (target !== base && !target.startsWith(base + sep)) {
    throw new PathEscapeError(relativePath);
  }
  return target;
}

/** Workspace-relative path with forward slashes, for portable artifact records. */
export function toPosixRelative(root: string, absolutePath: string): string {
  return relative(resolve(root), resolve(absolutePath)).split(sep).join('/');
}
