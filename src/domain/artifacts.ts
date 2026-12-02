/**
 * Artifact contracts for the three open-ended stages.
 *
 * An agent produces these files; it never decides whether they are good enough.
 * The schemas live here (pure, no I/O) and the file-level checks live in
 * `src/services/artifacts/`. A stage may only advance when both pass.
 *
 * Every artifact carries `simulated` and `provider` so a simulated run can never
 * be mistaken for a real one (plan §8.5).
 */

import { z } from 'zod';

const IsoDateTime = z
  .string()
  .refine((s) => !Number.isNaN(Date.parse(s)), 'must be an ISO-8601 datetime');

const BusinessId = z.string().regex(/^biz_[a-z0-9]{8,}$/, 'business id must look like biz_<8+>');

const HexColour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a #rrggbb colour');

export const VERIFICATION_STATUSES = [
  'verified',
  'inferred',
  'unavailable',
  'conflicting',
] as const;

export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export interface ValidationIssue {
  path: string;
  message: string;
}

export class ArtifactValidationError extends Error {
  constructor(
    readonly stage: 'research' | 'design' | 'development',
    readonly issues: readonly ValidationIssue[],
  ) {
    super(
      `Invalid ${stage} artifact:\n` +
        issues.map((i) => `  - ${i.path}: ${i.message}`).join('\n'),
    );
    this.name = 'ArtifactValidationError';
  }
}

/* ------------------------------------------------------------------ */
/* Research                                                            */
/* ------------------------------------------------------------------ */

export const RESEARCH_SOURCE_TYPES = [
  'official_website',
  'social_profile',
  'directory',
  'review',
  'news',
  'other',
] as const;

export const RESEARCH_VERIFICATION_STATUSES = ['complete', 'partial'] as const;

export const ResearchSource = z.object({
  url: z.string().url(),
  title: z.string().min(1).max(300),
  sourceType: z.enum(RESEARCH_SOURCE_TYPES),
  retrievedAt: IsoDateTime,
  /** What this source actually supports. A source with no claim is noise. */
  claimsSupported: z.array(z.string().min(1).max(300)).min(1).max(20),
  /** Verification notes: official, disputed, stale, unofficial mirror, etc. */
  notes: z.string().max(1000).nullable(),
  verificationStatus: z.enum(VERIFICATION_STATUSES),
});

export const ResearchAsset = z.object({
  assetType: z.string().min(1).max(50),
  /** Relative to the business workspace. Validated on disk. */
  localPath: z.string().min(1),
  sourceUrl: z.string().url().nullable(),
  mimeType: z.string().min(1).max(120).nullable(),
  verificationStatus: z.enum(VERIFICATION_STATUSES),
});

export const ResearchPackage = z.object({
  schemaVersion: z.literal(1),
  businessId: BusinessId,
  simulated: z.boolean(),
  provider: z.string().min(1),
  generatedAt: IsoDateTime,
  summary: z.string().min(20).max(4000),
  facts: z.object({
    name: z.string().min(1),
    category: z.string().nullable(),
    city: z.string().nullable(),
    /** Kept here for the import-supplied starting point. */
    website: z.string().nullable(),
  }),
  /** The official website the researcher found, if any. */
  website: z.string().url().nullable(),
  contact: z.object({
    phone: z.string().max(40).nullable(),
    email: z.string().email().nullable(),
    address: z.string().max(300).nullable(),
  }),
  services: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        description: z.string().max(600).nullable(),
      }),
    )
    .max(30),
  brand: z.object({
    tone: z.string().min(1).max(100),
    /** May be empty: a business does not always expose identifiable colours. */
    colors: z.array(HexColour).max(8),
    confidence: z.enum(['verified', 'inferred', 'unknown']),
    logoAssetPath: z.string().min(1).max(500).nullable(),
  }),
  /** At least one source: an unsourced research package is not research. */
  sources: z.array(ResearchSource).min(1).max(50),
  assets: z.array(ResearchAsset).max(50),
  management: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        role: z.string().max(120).nullable(),
        sourceUrl: z.string().url().nullable(),
      }),
    )
    .max(20),
  socialProfiles: z
    .array(
      z.object({
        platform: z.string().min(1).max(50),
        url: z.string().url(),
      }),
    )
    .max(20),
  verification: z.object({
    status: z.enum(RESEARCH_VERIFICATION_STATUSES),
    missingInformation: z.array(z.string().min(1).max(300)).max(50),
  }),
  recommendedSections: z.array(z.string().min(1).max(50)).max(20),
});

export type ResearchPackage = z.infer<typeof ResearchPackage>;

/**
 * An agent can ask for a human decision without HTTP by writing this file.
 * It is checked before a research package is allowed to advance.
 */
export const ResearchReviewRequest = z.object({
  reason: z.string().min(1).max(1000),
  missingInformation: z.array(z.string().min(1).max(300)).max(50).default([]),
});

export type ResearchReviewRequest = z.infer<typeof ResearchReviewRequest>;

/* ------------------------------------------------------------------ */
/* Design                                                              */
/* ------------------------------------------------------------------ */

export const DesignImage = z.object({
  role: z.string().min(1).max(50),
  /** Relative to the business workspace. Validated on disk. */
  assetPath: z.string().min(1),
  alt: z.string().min(1).max(300),
});

export const DesignPackage = z.object({
  schemaVersion: z.literal(1),
  businessId: BusinessId,
  simulated: z.boolean(),
  provider: z.string().min(1),
  generatedAt: IsoDateTime,
  site: z.object({
    title: z.string().min(1).max(200),
    tagline: z.string().min(1).max(300),
    description: z.string().min(20).max(2000),
    language: z.string().min(2).max(10),
  }),
  theme: z.object({
    primaryColor: HexColour,
    secondaryColor: HexColour,
    accentColor: HexColour,
    headingFont: z.string().min(1).max(100),
    bodyFont: z.string().min(1).max(100),
  }),
  content: z.object({
    hero: z.object({
      heading: z.string().min(1).max(200),
      subheading: z.string().min(1).max(400),
      ctaLabel: z.string().min(1).max(80),
    }),
    about: z.string().min(40).max(4000),
    services: z
      .array(
        z.object({
          title: z.string().min(1).max(120),
          description: z.string().min(1).max(600),
        }),
      )
      .min(1)
      .max(12),
    contact: z.object({
      phone: z.string().min(1).max(40),
      email: z.string().email().nullable(),
      address: z.string().max(300).nullable(),
    }),
    footer: z.string().min(1).max(300),
  }),
  images: z.array(DesignImage).max(20),
  sections: z.array(z.string().min(1).max(50)).min(1).max(20),
});

export type DesignPackage = z.infer<typeof DesignPackage>;

/* ------------------------------------------------------------------ */
/* Development                                                         */
/* ------------------------------------------------------------------ */

export const BuildCheck = z.object({
  name: z.string().min(1).max(100),
  passed: z.boolean(),
  detail: z.string().max(1000).nullable(),
});

export const BuildReport = z.object({
  schemaVersion: z.literal(1),
  businessId: BusinessId,
  simulated: z.boolean(),
  provider: z.string().min(1),
  builtAt: IsoDateTime,
  entryPoint: z.literal('index.html'),
  /** Relative to the website directory. Validated on disk. */
  files: z.array(z.string().min(1)).min(1).max(200),
  checks: z.array(BuildCheck).min(1).max(50),
  ok: z.boolean(),
});

export type BuildReport = z.infer<typeof BuildReport>;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export const ARTIFACT_FILENAMES = {
  research: 'research/research-package.json',
  design: 'design/design-package.json',
  development: 'website/build-report.json',
} as const;

/** Human-readable research notes. Required for a research package to count. */
export const RESEARCH_NOTES_PATH = 'research/notes.md';

/** Written by an agent that wants a human decision instead of advancing. */
export const RESEARCH_REVIEW_PATH = 'research/review-request.json';

/**
 * Cross-cutting checks that apply to every artifact, independent of shape.
 * A simulated artifact must say it is simulated; a non-simulated artifact must
 * not claim to be, so a real provider cannot hide behind the marker.
 */
export function checkProvenance(
  artifact: { simulated: boolean; provider: string },
  expected: { simulated: boolean },
  path = 'simulated',
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (artifact.simulated !== expected.simulated) {
    issues.push({
      path,
      message: `expected simulated=${String(expected.simulated)} but artifact says ${String(artifact.simulated)}`,
    });
  }
  return issues;
}

/** Convert a Zod failure into the issue shape used by the validators. */
export function zodIssues(error: z.ZodError, prefix = ''): ValidationIssue[] {
  return error.issues.map((issue) => ({
    path: `${prefix}${issue.path.join('.') || '(root)'}`,
    message: issue.message,
  }));
}
