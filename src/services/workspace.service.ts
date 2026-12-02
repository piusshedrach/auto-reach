import { access, mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ValidationError } from '../errors.js';

/**
 * Every business gets an isolated directory tree:
 *
 *   data/businesses/{businessId}/research
 *                              /assets
 *                              /design
 *                              /website
 *                              /logs
 *
 * The path is derived from the **generated id**, never from the business name.
 * A name can contain `..`, a slash, a reserved Windows device name, or a
 * collision; an id cannot (plan §6.3).
 */

export const WORKSPACE_SUBDIRECTORIES = [
  'research',
  'assets',
  'design',
  'website',
  'logs',
] as const;

export type WorkspaceSubdirectory = (typeof WORKSPACE_SUBDIRECTORIES)[number];

/** Mirrors the id contract in `domain/task.ts`. */
const BUSINESS_ID_PATTERN = /^biz_[a-z0-9]{8,}$/;

export class WorkspaceService {
  constructor(private readonly root: string) {}

  /**
   * Refuse to interpolate anything that is not a well-formed business id into a
   * filesystem path. This is the single guard against path traversal.
   */
  assertValidBusinessId(businessId: string): void {
    if (!BUSINESS_ID_PATTERN.test(businessId)) {
      throw new ValidationError(`Refusing to build a workspace path for '${businessId}'`);
    }
  }

  /** The path stored on the business row. Relative, so the project stays movable. */
  relativePath(businessId: string): string {
    this.assertValidBusinessId(businessId);
    return join(this.root, businessId);
  }

  /** The path handed to agents, which run with their own working directory. */
  absolutePath(businessId: string): string {
    return resolve(this.relativePath(businessId));
  }

  subdirectoryPath(businessId: string, subdirectory: WorkspaceSubdirectory): string {
    return join(this.relativePath(businessId), subdirectory);
  }

  /** Create the full tree. Idempotent — safe to call again for any stage. */
  async create(businessId: string): Promise<string> {
    const base = this.relativePath(businessId);
    await Promise.all(
      WORKSPACE_SUBDIRECTORIES.map((subdirectory) =>
        mkdir(join(base, subdirectory), { recursive: true }),
      ),
    );
    return base;
  }

  /** Create one subdirectory for a stage that needs it later. */
  async ensureSubdirectory(
    businessId: string,
    subdirectory: WorkspaceSubdirectory,
  ): Promise<string> {
    const path = this.subdirectoryPath(businessId, subdirectory);
    await mkdir(path, { recursive: true });
    return path;
  }

  async exists(businessId: string): Promise<boolean> {
    try {
      await access(this.relativePath(businessId));
      return true;
    } catch {
      return false;
    }
  }

  /** Used when a row fails after its workspace was created, to avoid orphans. */
  async remove(businessId: string): Promise<void> {
    await rm(this.relativePath(businessId), { recursive: true, force: true });
  }
}
