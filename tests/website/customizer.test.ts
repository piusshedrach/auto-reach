import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { customizeTemplate } from '../../src/modules/website/customizer.js';
import { requireTemplate } from '../../src/modules/website/templates.js';
import { validateDevelopmentArtifact } from '../../src/services/artifacts/validator.js';

const BUSINESS_ID = 'biz_customizer0001';

describe('website template customization', () => {
  let root: string;

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function setup() {
    root = await mkdtemp(join(tmpdir(), 'auto-reach-template-'));
    await mkdir(join(root, 'research/assets'), { recursive: true });
    return root;
  }

  it('applies the business name, WhatsApp number, logo, and founder photo', async () => {
    await setup();
    const template = requireTemplate('dental-static');

    // Stand-ins for research-extracted assets: the logo keeps the template's
    // binary content here, the founder photo is a template image.
    const logo = join(root, 'research/assets/logo.png');
    const founder = join(root, 'research/assets/founder.png');
    await writeFile(logo, Buffer.from('researched-logo'));
    await writeFile(founder, Buffer.from('researched-founder'));

    const result = await customizeTemplate({
      template,
      websiteDir: join(root, 'website'),
      business: { name: 'Acme Dental', phone: '+2348031234567', email: null, address: null },
      logo: { path: logo },
      founder: { path: founder, name: 'Dr. Ada Obi', role: 'Founder' },
    });

    const html = await readFile(join(root, 'website/index.html'), 'utf8');

    expect(html).toContain('Acme Dental');
    expect(html).toContain('wa.me/2348031234567');
    expect(html).toContain('tel:+2348031234567');
    expect(html).not.toContain('Peniel');
    expect(html).not.toContain('2348116777228');

    // The template's own logo and team photo are replaced, not kept.
    expect(html).toContain('images/founder.png');
    expect(html).toContain('Dr. Ada Obi');
    expect(await readFile(join(root, 'website/assets/logo.png'), 'utf8')).toBe(
      'researched-logo',
    );

    expect(result.checks.every((check) => check.passed)).toBe(true);
    expect(result.files).toContain('index.html');
    expect(result.files).toContain('assets/logo.png');
    expect(result.files).toContain('images/founder.png');
  });

  it('falls back to a monogram when research found no logo', async () => {
    await setup();
    const template = requireTemplate('dental-static');

    const result = await customizeTemplate({
      template,
      websiteDir: join(root, 'website'),
      business: { name: 'Acme Dental', phone: '+2348031234567', email: null, address: null },
      logo: null,
      founder: null,
    });

    const html = await readFile(join(root, 'website/index.html'), 'utf8');
    expect(html).toContain('assets/logo.svg');
    expect(html).not.toContain('Peniel');
    expect(result.files).toContain('assets/logo.svg');
  });

  it('produces a build report the validator accepts independently', async () => {
    await setup();
    const template = requireTemplate('dental-static');
    const businessName = 'Acme Dental';
    const phone = '+2348031234567';

    const result = await customizeTemplate({
      template,
      websiteDir: join(root, 'website'),
      business: { name: businessName, phone, email: null, address: null },
      logo: null,
      founder: null,
    });

    await writeFile(
      join(root, 'website/build-report.json'),
      JSON.stringify({
        schemaVersion: 1,
        businessId: BUSINESS_ID,
        simulated: true,
        provider: 'test',
        builtAt: new Date().toISOString(),
        entryPoint: 'index.html',
        files: result.files,
        checks: result.checks,
        ok: true,
      }),
    );

    await expect(
      validateDevelopmentArtifact({
        workspaceRoot: root,
        businessId: BUSINESS_ID,
        simulated: true,
        development: {
          businessName,
          phone,
          allowedRemoteHosts: template.allowedRemoteHosts,
          forbiddenStrings: [
            template.originalIdentity.brandName,
            template.originalIdentity.wordmark,
            template.originalIdentity.phone,
          ],
        },
      }),
    ).resolves.toBeTruthy();
  });

  it('rejects a site that still carries the template business identity', async () => {
    await setup();
    const template = requireTemplate('dental-static');
    const businessName = 'Acme Dental';
    const phone = '+2348031234567';

    const result = await customizeTemplate({
      template,
      websiteDir: join(root, 'website'),
      business: { name: businessName, phone, email: null, address: null },
      logo: null,
      founder: null,
    });

    // Put the template identity back: the validator must catch it even though
    // the build report claims success.
    const entry = join(root, 'website/index.html');
    const html = await readFile(entry, 'utf8');
    await writeFile(entry, html.replace('Acme Dental', template.originalIdentity.brandName));

    await writeFile(
      join(root, 'website/build-report.json'),
      JSON.stringify({
        schemaVersion: 1,
        businessId: BUSINESS_ID,
        simulated: true,
        provider: 'test',
        builtAt: new Date().toISOString(),
        entryPoint: 'index.html',
        files: result.files,
        checks: result.checks,
        ok: true,
      }),
    );

    await expect(
      validateDevelopmentArtifact({
        workspaceRoot: root,
        businessId: BUSINESS_ID,
        simulated: true,
        development: {
          businessName,
          phone,
          allowedRemoteHosts: template.allowedRemoteHosts,
          forbiddenStrings: [template.originalIdentity.brandName],
        },
      }),
    ).rejects.toThrow(/template identity/);
  });
});
