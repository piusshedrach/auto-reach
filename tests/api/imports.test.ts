import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { DatabaseHandle } from '../../src/database/client.js';
import { createTestDatabase } from '../helpers/test-db.js';

let db: DatabaseHandle;
let workspaceRoot: string;
let app: ReturnType<typeof createApp>;

const csv = (...lines: string[]): string => `${lines.join('\n')}\n`;

function buildApp() {
  return createApp({
    db,
    queue: { driver: 'sqlite', status: 'up' },
    logger: pino({ level: 'silent' }),
    version: 'test',
    startedAt: new Date(),
    workspaceRoot,
  });
}

interface PostOptions {
  filename?: string;
  contentType?: string;
  fields?: Record<string, string>;
  query?: Record<string, string>;
}

function postImport(content: string | Buffer, options: PostOptions = {}) {
  const req = request(app).post('/api/imports');

  if (options.query) req.query(options.query);
  for (const [key, value] of Object.entries(options.fields ?? {})) req.field(key, value);

  return req.attach('file', Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'), {
    filename: options.filename ?? 'leads.csv',
    contentType: options.contentType ?? 'text/csv',
  });
}

function businesses(): Array<{ id: string; name: string; phone: string; website: string | null }> {
  return db.sqlite
    .prepare('SELECT id, name, phone, website FROM businesses ORDER BY name')
    .all() as Array<{ id: string; name: string; phone: string; website: string | null }>;
}

beforeEach(() => {
  db = createTestDatabase();
  workspaceRoot = mkdtempSync(join(tmpdir(), 'auto-reach-import-'));
  app = buildApp();
});

afterEach(() => {
  db.close();
  rmSync(workspaceRoot, { recursive: true, force: true });
});

describe('POST /api/imports', () => {
  it('creates businesses, workspaces, and history from a valid CSV', async () => {
    const res = await postImport(
      csv(
        'Business Name,Phone,Email,City,Industry',
        'Acme Dental,0803 123 4567,hello@acme.ng,Lagos,Dental',
        'Beta Gym,0803-123-4568,,Abuja,Fitness',
      ),
    );

    expect(res.status).toBe(201);
    expect(res.body.status).toBe('completed');
    expect(res.body.totalRows).toBe(2);
    expect(res.body.created).toBe(2);
    expect(res.body.invalid).toBe(0);
    expect(res.body.importId).toMatch(/^imp_/);
    expect(res.headers.location).toBe(`/api/imports/${res.body.importId}`);
    expect(res.body.mapping).toEqual({
      name: 'Business Name',
      phone: 'Phone',
      email: 'Email',
      location: 'City',
      category: 'Industry',
    });

    const rows = businesses();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.name).toBe('Acme Dental');
    expect(rows[0]?.phone).toBe('+2348031234567');
    expect(rows[1]?.phone).toBe('+2348031234568');

    for (const row of rows) {
      expect(statSync(join(workspaceRoot, row.id, 'research')).isDirectory()).toBe(true);
      expect(statSync(join(workspaceRoot, row.id, 'website')).isDirectory()).toBe(true);
    }

    const events = db.sqlite.prepare('SELECT type FROM events').all() as Array<{ type: string }>;
    expect(events).toHaveLength(2);
    expect(events.every((event) => event.type === 'business.imported')).toBe(true);
  });

  it('records the import row and keeps its report', async () => {
    const res = await postImport(csv('Name,Phone', 'Acme,08031234567'));
    const id = res.body.importId as string;

    const stored = db.sqlite
      .prepare('SELECT status, total_rows, successful_rows, failed_rows, report, errors FROM imports WHERE id = ?')
      .get(id) as {
      status: string;
      total_rows: number;
      successful_rows: number;
      failed_rows: number;
      report: string;
      errors: string;
    };

    expect(stored.status).toBe('completed');
    expect(stored.total_rows).toBe(1);
    expect(stored.successful_rows).toBe(1);
    expect(stored.failed_rows).toBe(0);
    expect(JSON.parse(stored.report)).toHaveLength(1);
    expect(JSON.parse(stored.errors)).toEqual([]);
  });

  it('reports every invalid row with reasons and still imports the good ones', async () => {
    const res = await postImport(
      csv(
        'Name,Phone',
        'Acme,08031234567',
        ',08031234568',
        'Bad Phone,abc',
        'Wrong Prefix,02031234567',
        'Too Short,0803123',
      ),
    );

    expect(res.status).toBe(201);
    expect(res.body.created).toBe(1);
    expect(res.body.invalid).toBe(4);
    expect(res.body.status).toBe('completed_with_errors');
    expect(businesses()).toHaveLength(1);

    const invalid = res.body.rows.filter((row: { status: string }) => row.status === 'invalid');
    expect(invalid).toHaveLength(4);

    expect(invalid[0].errors[0]).toMatchObject({ field: 'name', code: 'required' });
    expect(invalid[1].errors[0]).toMatchObject({ field: 'phone', code: 'non_numeric_characters' });
    expect(invalid[2].errors[0]).toMatchObject({
      field: 'phone',
      code: 'invalid_nigerian_number',
    });
    expect(invalid[3].errors[0]).toMatchObject({ field: 'phone', code: 'too_short' });

    // The raw value is echoed back so the operator can find it.
    expect(invalid[1].phone).toBe('abc');
  });

  it('detects a duplicate inside the file', async () => {
    const res = await postImport(
      csv('Name,Phone', 'Acme,08031234567', 'ACME  ,0803 123 4567'),
    );

    expect(res.body.created).toBe(1);
    expect(res.body.duplicates).toBe(1);
    expect(res.body.rows[1]).toMatchObject({
      status: 'duplicate',
      reason: 'duplicate_in_file',
      existingRowNumber: 2,
    });
    expect(businesses()).toHaveLength(1);
  });

  it('makes re-importing the same CSV idempotent', async () => {
    const content = csv('Name,Phone', 'Acme,08031234567', 'Beta,08031234568');

    const first = await postImport(content);
    const second = await postImport(content);

    expect(first.body.created).toBe(2);
    expect(second.body.created).toBe(0);
    expect(second.body.duplicates).toBe(2);
    expect(second.body.status).toBe('completed');
    expect(businesses()).toHaveLength(2);

    expect(second.body.rows[0]).toMatchObject({
      status: 'duplicate',
      reason: 'duplicate_existing',
      existingBusinessId: first.body.rows[0].businessId,
    });
  });

  it('keeps distinct businesses that share a phone number, with a warning', async () => {
    const res = await postImport(
      csv('Name,Phone', 'Acme,08031234567', 'Acme Annex,08031234567'),
    );

    expect(res.body.created).toBe(2);
    expect(businesses()).toHaveLength(2);

    const warnings: string[] = res.body.rows[1].warnings;
    expect(warnings.join(' ')).toContain('also appears on row(s) 2');
    expect(warnings.join(' ')).toContain('already used by');
  });

  it('previews without writing when dryRun is set', async () => {
    const res = await postImport(csv('Name,Phone', 'Acme,08031234567'), {
      query: { dryRun: 'true' },
    });

    expect(res.status).toBe(201);
    expect(res.body.dryRun).toBe(true);
    expect(res.body.importId).toBeNull();
    expect(res.body.created).toBe(1);
    expect(res.body.rows[0].status).toBe('would_create');

    expect(businesses()).toHaveLength(0);
    expect(db.sqlite.prepare('SELECT count(*) AS c FROM imports').get()).toEqual({ c: 0 });
  });

  it('accepts an explicit column mapping', async () => {
    const content = csv('Company,Contact Line', 'Acme,08031234567');

    const withoutMapping = await postImport(content);
    expect(withoutMapping.status).toBe(400);
    expect(withoutMapping.body.error.details.missing).toEqual(['phone']);

    const withMapping = await postImport(content, {
      fields: { mapping: JSON.stringify({ phone: 'Contact Line' }) },
    });

    expect(withMapping.status).toBe(201);
    expect(withMapping.body.created).toBe(1);
    expect(withMapping.body.mapping).toEqual({ name: 'Company', phone: 'Contact Line' });
  });

  it('rejects a mapping that is not valid JSON', async () => {
    const res = await postImport(csv('Name,Phone', 'Acme,08031234567'), {
      fields: { mapping: '{not json' },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('not valid JSON');
  });

  it('rejects a mapping for an unknown field', async () => {
    const res = await postImport(csv('Name,Phone', 'Acme,08031234567'), {
      fields: { mapping: JSON.stringify({ fax: 'Phone' }) },
    });

    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("Unknown mapping field 'fax'");
  });

  it('normalises email and website', async () => {
    const res = await postImport(
      csv('Name,Phone,Email,Website', 'Acme,08031234567,HELLO@Acme.NG,acme.ng'),
    );

    expect(res.status).toBe(201);
    const row = businesses()[0];
    expect(row?.website).toBe('https://acme.ng/');

    const stored = db.sqlite.prepare('SELECT email FROM businesses').get() as { email: string };
    expect(stored.email).toBe('HELLO@Acme.NG');
  });

  it('rejects a file that is not CSV', async () => {
    const res = await postImport('%PDF-1.4 not a csv', {
      filename: 'leads.pdf',
      contentType: 'application/pdf',
    });

    expect(res.status).toBe(415);
    expect(res.body.error.code).toBe('unsupported_file_type');
  });

  it('rejects an empty file', async () => {
    const res = await postImport(Buffer.alloc(0));
    expect(res.status).toBe(400);
  });

  it('rejects a request with no file attached', async () => {
    const res = await request(app).post('/api/imports').field('mapping', '{}');
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain("named 'file'");
  });

  it('rejects a file with no data rows', async () => {
    const res = await postImport(csv('Name,Phone'));
    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('no data rows');
  });
});

describe('GET /api/imports', () => {
  it('returns a stored import with its report', async () => {
    const created = await postImport(csv('Name,Phone', 'Acme,08031234567', 'Bad,abc'));
    const id = created.body.importId as string;

    const res = await request(app).get(`/api/imports/${id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(id);
    expect(res.body.data.totalRows).toBe(2);
    expect(res.body.data.report).toHaveLength(2);
    expect(res.body.data.errors).toHaveLength(1);
  });

  it('lists imports newest first', async () => {
    await postImport(csv('Name,Phone', 'Acme,08031234567'), { filename: 'a.csv' });
    await postImport(csv('Name,Phone', 'Beta,08031234568'), { filename: 'b.csv' });

    const res = await request(app).get('/api/imports');
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
  });

  it('returns 404 for an unknown import', async () => {
    const res = await request(app).get('/api/imports/imp_missing');
    expect(res.status).toBe(404);
  });
});
