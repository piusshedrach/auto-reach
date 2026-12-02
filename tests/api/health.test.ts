import { pino } from 'pino';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import type { DatabaseHandle } from '../../src/database/client.js';
import type { RedisHealthProbe } from '../../src/queues/connection.js';
import { createTestDatabase } from '../helpers/test-db.js';

let db: DatabaseHandle;

const probe = (up: boolean): RedisHealthProbe => ({
  ping: async () => up,
  close: async () => undefined,
});

function buildApp(options: { redis?: boolean; queueDown?: boolean } = {}) {
  return createApp({
    db,
    queue: { driver: 'sqlite', status: options.queueDown ? 'down' : 'up' },
    ...(options.redis === undefined ? {} : { redis: probe(options.redis) }),
    logger: pino({ level: 'silent' }),
    version: 'test',
    startedAt: new Date(Date.now() - 5_000),
  });
}

beforeEach(() => {
  db = createTestDatabase();
});

afterEach(() => {
  db.close();
});

describe('GET /health', () => {
  it('reports ok under the sqlite driver without probing Redis', async () => {
    const res = await request(buildApp()).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.dependencies.database).toBe('up');
    expect(res.body.dependencies.queue).toEqual({ driver: 'sqlite', status: 'up' });
    expect(res.body.dependencies.redis).toBe('not_configured');
    expect(res.body.uptimeSeconds).toBeGreaterThanOrEqual(4);
  });

  it('reports degraded when a configured Redis is down', async () => {
    const res = await request(buildApp({ redis: false })).get('/health');

    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');
    expect(res.body.dependencies.redis).toBe('down');
  });

  it('reports unhealthy with a 503 when the queue is down', async () => {
    const res = await request(buildApp({ queueDown: true })).get('/health');

    expect(res.status).toBe(503);
    expect(res.body.status).toBe('unhealthy');
  });

  it('never exposes credentials', async () => {
    const res = await request(buildApp()).get('/health');
    const body = JSON.stringify(res.body).toLowerCase();

    for (const forbidden of ['password', 'token', 'secret', 'apikey', 'api_key']) {
      expect(body).not.toContain(forbidden);
    }
  });
});

describe('error handling', () => {
  it('returns a structured 404 for unknown routes', async () => {
    const res = await request(buildApp()).get('/nope');

    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('route_not_found');
  });
});
