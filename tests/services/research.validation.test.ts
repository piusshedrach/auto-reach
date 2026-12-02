import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARTIFACT_FILENAMES,
  ArtifactValidationError,
  RESEARCH_NOTES_PATH,
} from '../../src/domain/artifacts.js';
import { validateResearchArtifact } from '../../src/services/artifacts/validator.js';

const BUSINESS_ID = 'biz_abcdefgh1234';

function packageJson(overrides: Record<string, unknown> = {}) {
  return {
    schemaVersion: 1,
    businessId: BUSINESS_ID,
    simulated: true,
    provider: 'test-agent',
    generatedAt: '2026-12-01T09:00:00.000Z',
    summary: 'A dental clinic in Lagos with two locations and a small team.',
    facts: {
      name: 'Acme Dental',
      category: 'dental clinic',
      city: 'Lagos',
      website: null,
    },
    website: null,
    contact: { phone: '+2348031234567', email: null, address: 'Lagos' },
    services: [{ name: 'Check-ups', description: null }],
    brand: {
      tone: 'professional',
      colors: ['#0f766e'],
      confidence: 'inferred',
      logoAssetPath: 'assets/logo/mark.svg',
    },
    sources: [
      {
        url: 'https://example.com/acme',
        title: 'Acme Dental profile',
        sourceType: 'directory',
        retrievedAt: '2026-12-01T09:00:00.000Z',
        claimsSupported: ['Acme Dental is a dental clinic in Lagos'],
        notes: null,
        verificationStatus: 'inferred',
      },
    ],
    assets: [
      {
        assetType: 'logo',
        localPath: 'assets/logo/mark.svg',
        sourceUrl: null,
        mimeType: 'image/svg+xml',
        verificationStatus: 'inferred',
      },
    ],
    management: [],
    socialProfiles: [],
    verification: { status: 'complete', missingInformation: [] },
    recommendedSections: ['hero', 'contact'],
    ...overrides,
  };
}

describe('research artifact validation', () => {
  let root: string;

  async function workspace(overrides: Record<string, unknown> = {}, notes = 'Checked the directory listing and the clinic phone number. Sources are listed.') {
    root = await mkdtemp(join(tmpdir(), 'ar-research-'));
    await mkdir(join(root, 'research'), { recursive: true });
    await mkdir(join(root, 'assets', 'logo'), { recursive: true });
    await writeFile(join(root, 'assets', 'logo', 'mark.svg'), '<svg></svg>', 'utf8');
    await writeFile(
      join(root, ARTIFACT_FILENAMES.research),
      JSON.stringify(packageJson(overrides), null, 2),
      'utf8',
    );
    await writeFile(join(root, RESEARCH_NOTES_PATH), notes, 'utf8');
    return root;
  }

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
  });

  it('accepts a complete, sourced package with notes', async () => {
    const result = await validateResearchArtifact({
      workspaceRoot: await workspace(),
      businessId: BUSINESS_ID,
      simulated: true,
    });

    expect(result.criticalGaps).toEqual([]);
    expect(result.package.facts.city).toBe('Lagos');
    expect(result.notesPath).toBe(RESEARCH_NOTES_PATH);
  });

  it('rejects empty notes, because empty notes are not research', async () => {
    await expect(
      validateResearchArtifact({
        workspaceRoot: await workspace({}, '   '),
        businessId: BUSINESS_ID,
        simulated: true,
      }),
    ).rejects.toBeInstanceOf(ArtifactValidationError);
  });

  it('rejects a logo path that does not exist on disk', async () => {
    await expect(
      validateResearchArtifact({
        workspaceRoot: await workspace({
          brand: {
            tone: 'professional',
            colors: ['#0f766e'],
            confidence: 'inferred',
            logoAssetPath: 'assets/logo/missing.svg',
          },
        }),
        businessId: BUSINESS_ID,
        simulated: true,
      }),
    ).rejects.toBeInstanceOf(ArtifactValidationError);
  });

  it('returns critical gaps instead of throwing for a partial package', async () => {
    const result = await validateResearchArtifact({
      workspaceRoot: await workspace({
        verification: {
          status: 'partial',
          missingInformation: ['official website could not be verified'],
        },
      }),
      businessId: BUSINESS_ID,
      simulated: true,
    });

    expect(result.criticalGaps).toContain('official website could not be verified');
  });

  it('treats a missing category or city as a critical gap', async () => {
    const result = await validateResearchArtifact({
      workspaceRoot: await workspace({
        facts: {
          name: 'Acme Dental',
          category: null,
          city: null,
          website: null,
        },
      }),
      businessId: BUSINESS_ID,
      simulated: true,
    });

    expect(result.criticalGaps).toContain('business category is missing');
    expect(result.criticalGaps).toContain('business location is missing');
  });
});
