import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { DatabaseHandle } from '../../src/database/client.js';
import { BusinessRepository } from '../../src/database/repositories/business.repository.js';
import { NotFoundError } from '../../src/errors.js';
import { createTestDatabase } from '../helpers/test-db.js';

let db: DatabaseHandle;
let repo: BusinessRepository;

beforeEach(() => {
  db = createTestDatabase();
  repo = new BusinessRepository(db);
});

afterEach(() => {
  db.close();
});

function makeBusiness(over: Partial<Parameters<BusinessRepository['create']>[0]> = {}) {
  return repo.create({
    name: 'Acme Dental',
    phone: '+254700000001',
    workspacePath: 'data/businesses/biz_test',
    ...over,
  });
}

describe('BusinessRepository', () => {
  it('creates a business in the imported state', () => {
    const business = makeBusiness();
    expect(business.id).toMatch(/^biz_/);
    expect(business.status).toBe('imported');
    expect(business.resumeState).toBeNull();
  });

  it('retrieves by id', () => {
    const created = makeBusiness();
    expect(repo.getById(created.id)?.name).toBe('Acme Dental');
  });

  it('throws NotFoundError for an unknown id', () => {
    expect(() => repo.getByIdOrThrow('biz_missing')).toThrow(NotFoundError);
  });

  it('finds every business sharing a phone number', () => {
    makeBusiness({ name: 'Acme Dental' });
    makeBusiness({ name: 'Acme Dental (Branch)' });
    makeBusiness({ name: 'Other', phone: '+254700000002' });

    expect(repo.findByPhone('+254700000001')).toHaveLength(2);
  });

  it('lists with filters and pagination', () => {
    makeBusiness({ category: 'dental' });
    makeBusiness({ category: 'gym', phone: '+254700000003' });

    expect(repo.list({ category: 'dental' })).toHaveLength(1);
    expect(repo.list({ limit: 1 })).toHaveLength(1);
    expect(repo.list()).toHaveLength(2);
  });

  it('updates non-status fields', () => {
    const created = makeBusiness();
    const updated = repo.update(created.id, { email: 'hello@acme.test' });
    expect(updated.email).toBe('hello@acme.test');
    expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(created.updatedAt.getTime());
  });

  it('applies a status change and resume state together', () => {
    const created = makeBusiness();
    const updated = repo.applyStatusChange(created.id, {
      status: 'human_review',
      resumeState: 'in_conversation',
    });
    expect(updated.status).toBe('human_review');
    expect(updated.resumeState).toBe('in_conversation');
  });

  it('throws when updating a missing business', () => {
    expect(() => repo.update('biz_missing', { name: 'x' })).toThrow(NotFoundError);
  });
});
