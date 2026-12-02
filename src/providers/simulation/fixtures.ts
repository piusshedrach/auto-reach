import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { customizeTemplate } from '../../modules/website/customizer.js';
import { requireTemplate, selectTemplate } from '../../modules/website/templates.js';
import { resolveInside } from '../../utils/paths.js';
import { sha256Hex } from '../../utils/hash.js';
import type { AgentExecutionRequest } from '../contracts.js';

export interface FixtureFacts {
  name: string;
  category: string | null;
  city: string | null;
  website: string | null;
  phone: string;
  email: string | null;
  location: string | null;
}

export interface FixtureResult {
  /** Workspace-relative artifact path. */
  artifact: string;
  /** Absolute path actually written (may be absent for a deliberate failure). */
  absolutePath: string;
  written: boolean;
}

const PROVIDER = {
  research: 'simulated-research',
  design: 'simulated-design',
  development: 'simulated-development',
} as const;

function factsFrom(request: AgentExecutionRequest): FixtureFacts {
  const ctx = request.context as Record<string, unknown>;
  const known = (ctx.knownFacts ?? {}) as Record<string, unknown>;
  return {
    name: typeof known.name === 'string' ? known.name : 'Fixture Business',
    category: typeof known.category === 'string' ? known.category : null,
    city: typeof known.city === 'string' ? known.city : null,
    website: typeof known.website === 'string' ? known.website : null,
    phone: typeof ctx.phone === 'string' ? ctx.phone : '+2340000000000',
    email: typeof ctx.email === 'string' ? ctx.email : null,
    location: typeof ctx.location === 'string' ? ctx.location : null,
  };
}

/** Resolve a workspace-relative path and refuse to escape the workspace. */
export function resolveInsideWorkspace(root: string, relativePath: string): string {
  return resolveInside(root, relativePath);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slug(value: string): string {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40) || 'business'
  );
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

/* ------------------------------------------------------------------ */
/* Research                                                            */
/* ------------------------------------------------------------------ */

export async function writeResearchFixture(
  request: AgentExecutionRequest,
  now: Date,
): Promise<FixtureResult> {
  const facts = factsFrom(request);
  const root = request.workspace.root;
  const scenario = request.scenario ?? 'happy';

  const assetRelative = 'assets/brand-mark.svg';
  const assetAbsolute = resolveInsideWorkspace(root, assetRelative);
  const initials = facts.name
    .split(/\s+/)
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  await mkdir(dirname(assetAbsolute), { recursive: true });
  await writeFile(
    assetAbsolute,
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${escapeHtml(
      facts.name,
    )}"><rect width="64" height="64" rx="14" fill="#0f766e"/><text x="32" y="41" text-anchor="middle" font-family="system-ui, sans-serif" font-size="24" fill="#ffffff">${escapeHtml(
      initials,
    )}</text></svg>\n`,
    'utf8',
  );

  const sources =
    scenario === 'invalid_research'
      ? []
      : [
          {
            url: `https://fixture.invalid/${slug(facts.name)}/profile`,
            title: `${facts.name} — fixture business profile`,
            sourceType: 'directory' as const,
            retrievedAt: now.toISOString(),
            claimsSupported: [
              `${facts.name} is listed as a ${facts.category ?? 'local'} business`,
              facts.city ? `It operates in ${facts.city}` : 'Its location is not listed',
            ],
            notes: 'Simulation fixture; this source does not exist.',
            verificationStatus: 'inferred' as const,
          },
          {
            url: `https://fixture.invalid/${slug(facts.name)}/reviews`,
            title: `${facts.name} — fixture review summary`,
            sourceType: 'review' as const,
            retrievedAt: now.toISOString(),
            claimsSupported: ['Customer feedback themes for the business'],
            notes: 'Simulation fixture; review text is synthetic.',
            verificationStatus: 'inferred' as const,
          },
        ];

  const partial = scenario === 'partial_research';

  const pkg = {
    schemaVersion: 1,
    businessId: request.businessId,
    simulated: true,
    provider: PROVIDER.research,
    generatedAt: now.toISOString(),
    summary:
      `${facts.name} is a ${facts.category ?? 'local'} business` +
      `${facts.city ? ` in ${facts.city}` : ''}. ` +
      'This package was produced by the simulation provider and contains no real web research.',
    facts: {
      name: facts.name,
      category: facts.category,
      city: facts.city,
      website: facts.website,
    },
    website: facts.website,
    contact: {
      phone: facts.phone,
      email: facts.email,
      address: facts.location,
    },
    services: [],
    sources,
    brand: {
      tone: 'professional and approachable',
      colors: ['#0f766e', '#f59e0b', '#0b1f1c'],
      confidence: 'inferred' as const,
      logoAssetPath: assetRelative,
    },
    assets: [
      {
        assetType: 'logo',
        localPath: assetRelative,
        sourceUrl: null,
        mimeType: 'image/svg+xml',
        verificationStatus: 'inferred' as const,
      },
    ],
    management: [],
    socialProfiles: [],
    verification: {
      status: partial ? ('partial' as const) : ('complete' as const),
      missingInformation: partial ? ['official website could not be verified'] : [],
    },
    recommendedSections: ['hero', 'about', 'services', 'contact'],
  };

  const artifact = 'research/research-package.json';
  await writeJson(resolveInsideWorkspace(root, artifact), pkg);

  await writeFile(
    resolveInsideWorkspace(root, 'research/notes.md'),
    [
      `# ${facts.name} — research notes`,
      '',
      `Simulation run for ${facts.name}. The fixture sources are synthetic and`,
      `were not retrieved from the internet. Category: ${facts.category ?? 'unknown'}.`,
      `Location: ${facts.city ?? 'unknown'}.`,
      '',
    ].join('\n'),
    'utf8',
  );

  if (scenario === 'research_review_request') {
    await writeJson(resolveInsideWorkspace(root, 'research/review-request.json'), {
      reason: 'The simulation agent needs a human decision before design starts.',
      missingInformation: ['confirm the official logo'],
    });
  }

  return {
    artifact,
    absolutePath: resolveInsideWorkspace(root, artifact),
    written: true,
  };
}

/* ------------------------------------------------------------------ */
/* Design                                                              */
/* ------------------------------------------------------------------ */

interface ResearchShape {
  brand?: { colors?: string[]; logoAssetPath?: string | null };
  facts?: { name?: string; category?: string | null; city?: string | null };
  assets?: Array<{ assetType?: string; localPath?: string }>;
  management?: Array<{ name?: string; role?: string | null }>;
}

async function readResearch(root: string, relativePath: string): Promise<ResearchShape> {
  try {
    return JSON.parse(
      await readFile(resolveInsideWorkspace(root, relativePath), 'utf8'),
    ) as ResearchShape;
  } catch {
    return {};
  }
}

export async function writeDesignFixture(
  request: AgentExecutionRequest,
  now: Date,
): Promise<FixtureResult> {
  const facts = factsFrom(request);
  const root = request.workspace.root;
  const scenario = request.scenario ?? 'happy';
  const researchPath =
    typeof request.context.researchArtifact === 'string'
      ? request.context.researchArtifact
      : 'research/research-package.json';
  const research = await readResearch(root, researchPath);
  const colors = research.brand?.colors ?? ['#0f766e', '#f59e0b', '#0b1f1c'];

  // Research extracts a logo and, when one can be verified, a founder photo.
  // Those are the only assets the template is asked to swap in.
  const logoAssetPath =
    research.brand?.logoAssetPath ??
    research.assets?.find((asset) => asset.assetType === 'logo')?.localPath ??
    null;
  const founderAsset = research.assets?.find(
    (asset) => asset.assetType === 'management' || asset.assetType === 'founder',
  );
  const images: Array<{ role: string; assetPath: string; alt: string }> = [];
  if (logoAssetPath) {
    images.push({ role: 'logo', assetPath: logoAssetPath, alt: `${facts.name} logo` });
  }
  if (founderAsset?.localPath) {
    images.push({
      role: 'founder',
      assetPath: founderAsset.localPath,
      alt: research.management?.[0]?.name ?? `${facts.name} founder`,
    });
  }

  const invalid = scenario === 'invalid_design';
  const pkg = {
    schemaVersion: 1,
    businessId: request.businessId,
    simulated: true,
    provider: PROVIDER.design,
    generatedAt: now.toISOString(),
    site: {
      title: `${facts.name}${facts.city ? ` | ${facts.city}` : ''}`,
      tagline: `${facts.category ?? 'Trusted local service'}${facts.city ? ` in ${facts.city}` : ''}`,
      description: `${facts.name} provides ${facts.category ?? 'professional services'}${
        facts.city ? ` to customers in ${facts.city}` : ''
      }. Contact us to learn more about what we offer.`,
      language: 'en',
    },
    theme: {
      primaryColor: colors[0] ?? '#0f766e',
      secondaryColor: colors[1] ?? '#f59e0b',
      accentColor: colors[2] ?? '#0b1f1c',
      headingFont: 'system-ui',
      bodyFont: 'system-ui',
    },
    content: {
      hero: {
        heading: invalid ? '' : `${facts.name}`,
        subheading: `${facts.category ?? 'Professional services'}${
          facts.city ? ` in ${facts.city}` : ''
        }`,
        ctaLabel: 'Get in touch',
      },
      about: invalid
        ? 'Too short'
        : `${facts.name} is a ${facts.category ?? 'local business'}${
            facts.city ? ` based in ${facts.city}` : ''
          }. We focus on clear communication, dependable service, and doing the basics well.`,
      services: invalid
        ? []
        : [
            {
              title: 'Consultation',
              description: 'Talk to us about what you need and we will explain the options.',
            },
            {
              title: 'Delivery',
              description: 'We agree the scope up front and keep you updated as work progresses.',
            },
            {
              title: 'Support',
              description: 'Reach us after the work is done if you have questions.',
            },
          ],
      contact: {
        phone: facts.phone,
        email: facts.email,
        address: facts.location,
      },
      footer: `${facts.name} — ${new Date(now).getUTCFullYear()}`,
    },
    images,
    sections: ['hero', 'about', 'services', 'contact'],
  };

  const artifact = 'design/design-package.json';
  const absolutePath = resolveInsideWorkspace(root, artifact);

  if (scenario === 'missing_design') {
    return { artifact, absolutePath, written: false };
  }

  await writeJson(absolutePath, pkg);
  return { artifact, absolutePath, written: true };
}

/* ------------------------------------------------------------------ */
/* Development                                                         */
/* ------------------------------------------------------------------ */

interface DesignShape {
  images?: Array<{ role?: string; assetPath?: string; alt?: string }>;
}

async function readDesign(root: string, relativePath: string): Promise<DesignShape> {
  try {
    return JSON.parse(
      await readFile(resolveInsideWorkspace(root, relativePath), 'utf8'),
    ) as DesignShape;
  } catch {
    return {};
  }
}

export async function writeDevelopmentFixture(
  request: AgentExecutionRequest,
  now: Date,
): Promise<FixtureResult> {
  const facts = factsFrom(request);
  const root = request.workspace.root;
  const scenario = request.scenario ?? 'happy';
  const designPath =
    typeof request.context.designArtifact === 'string'
      ? request.context.designArtifact
      : 'design/design-package.json';
  const design = await readDesign(root, designPath);

  const requestedTemplate =
    typeof request.context.templateId === 'string' ? request.context.templateId : null;
  const template = requestedTemplate
    ? requireTemplate(requestedTemplate)
    : selectTemplate(facts.category);

  const logo = design.images?.find((image) => image.role === 'logo');
  const founder = design.images?.find((image) => image.role === 'founder');

  const websiteDir = resolveInsideWorkspace(root, 'website');

  const customization = await customizeTemplate({
    template,
    websiteDir,
    business: {
      name: facts.name,
      phone: facts.phone,
      email: facts.email,
      address: facts.location,
    },
    logo: logo?.assetPath
      ? { path: resolveInsideWorkspace(root, logo.assetPath) }
      : null,
    founder: founder?.assetPath
      ? { path: resolveInsideWorkspace(root, founder.assetPath) }
      : null,
  });

  if (scenario === 'invalid_development') {
    // Deliberately leave a placeholder and a remote asset the template does not
    // declare, so the validator has something concrete to reject.
    const entryPath = join(websiteDir, template.entryPoint);
    const html = await readFile(entryPath, 'utf8');
    await writeFile(
      entryPath,
      `${html}
<p>{{businessName}}</p>
<script src="https://cdn.example.com/tracker.js"></script>
`,
      'utf8',
    );
  }

  const failed = scenario === 'failed_build';

  const report = {
    schemaVersion: 1,
    businessId: request.businessId,
    simulated: true,
    provider: PROVIDER.development,
    builtAt: now.toISOString(),
    entryPoint: 'index.html',
    files: customization.files,
    checks: [
      ...customization.checks,
      {
        name: 'template_build_command',
        passed: !failed,
        detail: failed
          ? `build command '${template.buildCommand}' failed`
          : `build command '${template.buildCommand}' completed`,
      },
    ],
    ok: !failed,
  };

  const artifact = 'website/build-report.json';
  await writeJson(resolveInsideWorkspace(root, artifact), report);

  return {
    artifact,
    absolutePath: resolveInsideWorkspace(root, artifact),
    written: true,
  };
}


export function fixtureHash(request: AgentExecutionRequest): string {
  return sha256Hex(
    `${request.businessId}|${request.agentRole}|${request.executionId}|${request.scenario ?? 'happy'}`,
  ).slice(0, 16);
}
