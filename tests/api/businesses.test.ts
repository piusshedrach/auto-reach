import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { DatabaseHandle } from '../../src/database/client.js';
import { BusinessRepository } from '../../src/database/repositories/business.repository.js';
import { createTestDatabase } from '../helpers/test-db.js';

let db: DatabaseHandle;
let repo: BusinessRepository;
let app: ReturnType<typeof createApp>;

function seed(overrides: Partial<Parameters<BusinessRepository['create']>[0]> = {}) {
  return repo.create({
    name: 'Acme Dental',
    phone: '+2348031234567',
    workspacePath: 'data/businesses/biz_test',
    ...overrides,
  });
}

/** `businesses.import_id` is a real foreign key, so the import row must exist. */
function seedImport(id: string): string {
  db.sqlite
    .prepare('INSERT INTO imports (id, filename, status, created_at) VALUES (?, ?, ?, ?)')
    .run(id, 'leads.csv', 'completed', Date.now());
  return id;
}

beforeEach(() => {
  db = createTestDatabase();
  repo = new BusinessRepository(db);
  app = createApp({
    db,
    queue: { driver: 'sqlite', status: 'up' },
    logger: pino({ level: 'silent' }),
    version: 'test',
    startedAt: new Date(),
    // Nothing in these tests writes to disk; the path only has to be stable.
    workspaceRoot: join(tmpdir(), 'auto-reach-businesses-test'),
  });
});

afterEach(() => {
  db.close();
});

describe('GET /api/businesses', () => {
  it('lists businesses with pagination', async () => {
    seed({ name: 'Acme' });
    seed({ name: 'Beta', phone: '+2348031234568' });

    const res = await request(app).get('/api/businesses');

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination).toEqual({ limit: 100, offset: 0, count: 2 });
  });

  it('filters by category', async () => {
    seed({ name: 'Acme', category: 'Dental' });
    seed({ name: 'Beta', phone: '+2348031234568', category: 'Fitness' });

    const res = await request(app).get('/api/businesses').query({ category: 'Dental' });

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('Acme');
  });

  it('filters by status', async () => {
    seed({ name: 'Acme', status: 'imported' });
    seed({ name: 'Beta', phone: '+2348031234568', status: 'awaiting_response' });

    const res = await request(app).get('/api/businesses').query({ status: 'awaiting_response' });

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('Beta');
  });

  it('filters by import', async () => {
    seedImport('imp_one');
    seedImport('imp_two');
    seed({ name: 'Acme', importId: 'imp_one' });
    seed({ name: 'Beta', phone: '+2348031234568', importId: 'imp_two' });

    const res = await request(app).get('/api/businesses').query({ importId: 'imp_two' });

    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].name).toBe('Beta');
  });

  it('rejects an unknown status filter', async () => {
    const res = await request(app).get('/api/businesses').query({ status: 'nonsense' });
    expect(res.status).toBe(400);
  });
});

describe('GET /api/businesses/:id', () => {
  it('returns a business', async () => {
    const created = seed();

    const res = await request(app).get(`/api/businesses/${created.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(created.id);
    expect(res.body.data.phone).toBe('+2348031234567');
  });

  it('returns 404 for an unknown id', async () => {
    const res = await request(app).get('/api/businesses/biz_missing');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});

describe('PATCH /api/businesses/:id', () => {
  it('updates descriptive fields', async () => {
    const created = seed();

    const res = await request(app)
      .patch(`/api/businesses/${created.id}`)
      .send({ name: '  Acme Dental  ', category: 'Dental', location: 'Lagos' });

    expect(res.status).toBe(200);
    expect(res.body.data.name).toBe('Acme Dental');
    expect(res.body.data.category).toBe('Dental');
    expect(res.body.data.location).toBe('Lagos');
  });

  it('normalises a patched phone number', async () => {
    const created = seed();

    const res = await request(app)
      .patch(`/api/businesses/${created.id}`)
      .send({ phone: '0803 123 4568' });

    expect(res.status).toBe(200);
    expect(res.body.data.phone).toBe('+2348031234568');
  });

  it('rejects an invalid phone number', async () => {
    const created = seed();

    const res = await request(app)
      .patch(`/api/businesses/${created.id}`)
      .send({ phone: 'abc' });

    expect(res.status).toBe(400);
    expect(res.body.error.details.field).toBe('phone');
  });

  it('clears an optional field with null', async () => {
    const created = seed({ email: 'hello@acme.ng' });

    const res = await request(app)
      .patch(`/api/businesses/${created.id}`)
      .send({ email: null });

    expect(res.status).toBe(200);
    expect(res.body.data.email).toBeNull();
  });

  it('rejects an invalid website', async () => {
    const created = seed();

    const res = await request(app)
      .patch(`/api/businesses/${created.id}`)
      .send({ website: 'not a url' });

    expect(res.status).toBe(400);
    expect(res.body.error.details.field).toBe('website');
  });

  it('refuses to set status through PATCH', async () => {
    const created = seed();

    const res = await request(app)
      .patch(`/api/businesses/${created.id}`)
      .send({ status: 'awaiting_response' });

    expect(res.status).toBe(400);
    expect(res.body.error.details.issues[0].location).toBe('body');
    expect(db.sqlite.prepare('SELECT status FROM businesses').get()).toEqual({ status: 'imported' });
  });

  it('rejects an empty patch', async () => {
    const created = seed();

    const res = await request(app).patch(`/api/businesses/${created.id}`).send({});

    expect(res.status).toBe(400);
    expect(res.body.error.message).toContain('No updatable fields');
  });

  it('returns 404 for an unknown id', async () => {
    const res = await request(app).patch('/api/businesses/biz_missing').send({ name: 'X' });
    expect(res.status).toBe(404);
  });
});

describe('GET /api/businesses/:id/history', () => {
  it('returns the creation event', async () => {
    seedImport('imp_one');

    const created = repo.createWithEvent(
      {
        name: 'Acme Dental',
        phone: '+2348031234567',
        workspacePath: 'data/businesses/biz_test',
        importId: 'imp_one',
      },
      'business.imported',
      { importId: 'imp_one', rowNumber: 2 },
    );

    const res = await request(app).get(`/api/businesses/${created.id}/history`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].type).toBe('business.imported');
    expect(res.body.data[0].payload).toEqual({ importId: 'imp_one', rowNumber: 2 });
  });

  it('returns 404 for an unknown business', async () => {
    const res = await request(app).get('/api/businesses/biz_missing/history');
    expect(res.status).toBe(404);
  });
});
