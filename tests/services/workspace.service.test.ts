import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ValidationError } from '../../src/errors.js';
import { WorkspaceService, WORKSPACE_SUBDIRECTORIES } from '../../src/services/workspace.service.js';

const VALID_ID = `biz_${'a'.repeat(12)}`;

let root: string;
let service: WorkspaceService;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'auto-reach-workspace-'));
  service = new WorkspaceService(root);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('WorkspaceService', () => {
  it('creates every subdirectory for a business', async () => {
    await service.create(VALID_ID);

    for (const subdirectory of WORKSPACE_SUBDIRECTORIES) {
      expect(statSync(join(root, VALID_ID, subdirectory)).isDirectory()).toBe(true);
    }
  });

  it('derives the path from the id, never from a name', () => {
    expect(service.relativePath(VALID_ID)).toBe(join(root, VALID_ID));
  });

  it('returns an absolute path for agents', () => {
    expect(isAbsolute(service.absolutePath(VALID_ID))).toBe(true);
  });

  it('is idempotent', async () => {
    await service.create(VALID_ID);
    await expect(service.create(VALID_ID)).resolves.toBe(join(root, VALID_ID));
  });

  it('creates a single stage directory on demand', async () => {
    const path = await service.ensureSubdirectory(VALID_ID, 'website');
    expect(statSync(path).isDirectory()).toBe(true);
  });

  it('reports existence', async () => {
    expect(await service.exists(VALID_ID)).toBe(false);
    await service.create(VALID_ID);
    expect(await service.exists(VALID_ID)).toBe(true);
  });

  it('removes a workspace', async () => {
    await service.create(VALID_ID);
    await service.remove(VALID_ID);
    expect(await service.exists(VALID_ID)).toBe(false);
  });

  it.each([
    ['a path traversal attempt', 'biz_../../etc'],
    ['a name instead of an id', 'Acme Dental'],
    ['an empty string', ''],
    ['a foreign prefix', `imp_${'a'.repeat(12)}`],
    ['an id with an uppercase letter', 'biz_ABCDEFGH'],
  ])('refuses to build a path from %s', (_label, value) => {
    expect(() => service.relativePath(value)).toThrow(ValidationError);
  });
});
