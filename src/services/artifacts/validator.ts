import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  ARTIFACT_FILENAMES,
  ArtifactValidationError,
  BuildReport,
  checkProvenance,
  DesignPackage,
  RESEARCH_NOTES_PATH,
  ResearchPackage,
  zodIssues,
  type ValidationIssue,
} from '../../domain/artifacts.js';
import { resolveInside } from '../../utils/paths.js';

export interface ValidateArtifactInput {
  workspaceRoot: string;
  businessId: string;
  /** Whether the run is a simulation, used to check the provenance marker. */
  simulated: boolean;
  /** Workspace-relative override. Defaults to the stage's canonical path. */
  relativePath?: string;
  /**
   * Independent expectations for a generated website. Passed in by the caller
   * from the business row and the template registry; never read from the build
   * report, because the report is the agent's own claim.
   */
  development?: DevelopmentExpectations;
}

export interface DevelopmentExpectations {
  businessName: string;
  /** E.164 WhatsApp number the pipeline uses to reach the business. */
  phone: string;
  /** CDN hosts the selected template itself loads. */
  allowedRemoteHosts: readonly string[];
  /** Template identity that must not survive customization. */
  forbiddenStrings: readonly string[];
}

export interface ValidatedDevelopment {
  report: BuildReport;
  websiteDir: string;
  entryPoint: string;
  files: string[];
}

export interface ValidatedResearch {
  package: ResearchPackage;
  notesPath: string;
  /**
   * Missing information that makes the package unsafe to advance automatically.
   * A package with gaps is persisted as `partial` and parked for a human.
   */
  criticalGaps: string[];
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readJsonObject(
  stage: 'research' | 'design' | 'development',
  root: string,
  relativePath: string,
): Promise<{ value: Record<string, unknown>; absolutePath: string }> {
  let absolutePath: string;
  try {
    absolutePath = resolveInside(root, relativePath);
  } catch {
    throw new ArtifactValidationError(stage, [
      { path: relativePath, message: 'path escapes the business workspace' },
    ]);
  }

  let text: string;
  try {
    text = await readFile(absolutePath, 'utf8');
  } catch {
    throw new ArtifactValidationError(stage, [
      { path: relativePath, message: 'artifact file is missing or unreadable' },
    ]);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ArtifactValidationError(stage, [
      { path: relativePath, message: 'artifact is not valid JSON' },
    ]);
  }

  if (!isRecord(parsed)) {
    throw new ArtifactValidationError(stage, [
      { path: relativePath, message: 'artifact must be a JSON object' },
    ]);
  }

  return { value: parsed, absolutePath };
}

/* ------------------------------------------------------------------ */
/* Research                                                            */
/* ------------------------------------------------------------------ */

export async function validateResearchArtifact(
  input: ValidateArtifactInput,
): Promise<ValidatedResearch> {
  const relativePath = input.relativePath ?? ARTIFACT_FILENAMES.research;
  const { value } = await readJsonObject('research', input.workspaceRoot, relativePath);

  const parsed = ResearchPackage.safeParse(value);
  if (!parsed.success) {
    throw new ArtifactValidationError('research', zodIssues(parsed.error));
  }

  const pkg = parsed.data;
  const issues: ValidationIssue[] = [...checkProvenance(pkg, { simulated: input.simulated })];

  if (pkg.businessId !== input.businessId) {
    issues.push({
      path: 'businessId',
      message: `artifact belongs to '${pkg.businessId}', not '${input.businessId}'`,
    });
  }

  if (pkg.sources.length === 0) {
    issues.push({ path: 'sources', message: 'at least one source is required' });
  }

  for (const [index, asset] of pkg.assets.entries()) {
    const assetPath = resolveInside(input.workspaceRoot, asset.localPath);
    if (!(await exists(assetPath))) {
      issues.push({
        path: `assets.${index}.localPath`,
        message: `asset '${asset.localPath}' does not exist`,
      });
    }
  }

  if (pkg.brand.logoAssetPath !== null) {
    try {
      const logoPath = resolveInside(input.workspaceRoot, pkg.brand.logoAssetPath);
      if (!(await exists(logoPath))) {
        issues.push({
          path: 'brand.logoAssetPath',
          message: `logo '${pkg.brand.logoAssetPath}' does not exist`,
        });
      }
    } catch {
      issues.push({
        path: 'brand.logoAssetPath',
        message: 'logo path escapes the business workspace',
      });
    }
  }

  const notesPath = RESEARCH_NOTES_PATH;
  let notes = '';
  let notesRead = false;
  try {
    notes = await readFile(resolveInside(input.workspaceRoot, notesPath), 'utf8');
    notesRead = true;
  } catch {
    issues.push({ path: notesPath, message: 'research notes file is missing or unreadable' });
  }
  if (notesRead && notes.trim().length < 40) {
    issues.push({ path: notesPath, message: 'research notes are too short to be useful' });
  }

  if (issues.length > 0) throw new ArtifactValidationError('research', issues);

  const criticalGaps: string[] = [];
  if (!pkg.facts.category?.trim()) criticalGaps.push('business category is missing');
  if (!pkg.facts.city?.trim()) criticalGaps.push('business location is missing');
  if (pkg.verification.status !== 'complete') {
    if (pkg.verification.missingInformation.length > 0) {
      criticalGaps.push(...pkg.verification.missingInformation);
    } else {
      criticalGaps.push('the researcher marked the package as partial');
    }
  }

  return { package: pkg, notesPath, criticalGaps };
}

/* ------------------------------------------------------------------ */
/* Design                                                              */
/* ------------------------------------------------------------------ */

export async function validateDesignArtifact(input: ValidateArtifactInput): Promise<DesignPackage> {
  const relativePath = input.relativePath ?? ARTIFACT_FILENAMES.design;
  const { value } = await readJsonObject('design', input.workspaceRoot, relativePath);

  const parsed = DesignPackage.safeParse(value);
  if (!parsed.success) {
    throw new ArtifactValidationError('design', zodIssues(parsed.error));
  }

  const issues: ValidationIssue[] = [
    ...checkProvenance(parsed.data, { simulated: input.simulated }),
  ];

  if (parsed.data.businessId !== input.businessId) {
    issues.push({
      path: 'businessId',
      message: `artifact belongs to '${parsed.data.businessId}', not '${input.businessId}'`,
    });
  }

  for (const [index, image] of parsed.data.images.entries()) {
    const imagePath = resolveInside(input.workspaceRoot, image.assetPath);
    if (!(await exists(imagePath))) {
      issues.push({
        path: `images.${index}.assetPath`,
        message: `image '${image.assetPath}' does not exist`,
      });
    }
  }

  if (issues.length > 0) throw new ArtifactValidationError('design', issues);
  return parsed.data;
}

/* ------------------------------------------------------------------ */
/* Development                                                         */
/* ------------------------------------------------------------------ */

const REMOTE_REFERENCE = /^(https?:)?\/\//i;

function referenceHost(reference: string): string | null {
  try {
    const url = new URL(reference.startsWith('//') ? `https:${reference}` : reference);
    return url.hostname.toLowerCase();
  } catch {
    return null;
  }
}

function digitsOnly(value: string): string {
  return value.replace(/\D/g, '');
}

function extractLocalReferences(html: string): string[] {
  const references: string[] = [];
  const pattern = /<(?:link|script|img)\b[^>]*\b(?:href|src)\s*=\s*["']([^"']+)["']/gi;

  for (const match of html.matchAll(pattern)) {
    const reference = match[1]?.trim();
    if (!reference) continue;
    if (reference.startsWith('#') || reference.startsWith('data:')) continue;
    references.push(reference);
  }

  return references;
}

export async function validateDevelopmentArtifact(
  input: ValidateArtifactInput,
): Promise<ValidatedDevelopment> {
  const relativePath = input.relativePath ?? ARTIFACT_FILENAMES.development;
  const { value } = await readJsonObject('development', input.workspaceRoot, relativePath);

  const parsed = BuildReport.safeParse(value);
  if (!parsed.success) {
    throw new ArtifactValidationError('development', zodIssues(parsed.error));
  }

  const report = parsed.data;
  const issues: ValidationIssue[] = [
    ...checkProvenance(report, { simulated: input.simulated }),
  ];

  if (report.businessId !== input.businessId) {
    issues.push({
      path: 'businessId',
      message: `report belongs to '${report.businessId}', not '${input.businessId}'`,
    });
  }

  if (!report.ok) {
    issues.push({ path: 'ok', message: 'build report says the build did not succeed' });
  }

  for (const [index, check] of report.checks.entries()) {
    if (!check.passed) {
      issues.push({
        path: `checks.${index}.${check.name}`,
        message: check.detail ?? 'check failed',
      });
    }
  }

  const websiteDir = resolveInside(input.workspaceRoot, 'website');

  for (const [index, file] of report.files.entries()) {
    const filePath = resolveInside(websiteDir, file);
    if (!(await exists(filePath))) {
      issues.push({
        path: `files.${index}`,
        message: `reported file '${file}' does not exist in the website directory`,
      });
    }
  }

  const entryPointPath = resolveInside(websiteDir, report.entryPoint);
  if (!(await exists(entryPointPath))) {
    throw new ArtifactValidationError('development', [
      ...issues,
      { path: 'entryPoint', message: `entry point '${report.entryPoint}' does not exist` },
    ]);
  }

  const html = await readFile(entryPointPath, 'utf8');

  if (!/<title>\s*[^<\s][^<]*<\/title>/i.test(html)) {
    issues.push({ path: 'index.html', message: 'missing a non-empty <title>' });
  }

  if (/\{\{[^}]+\}\}/.test(html)) {
    issues.push({ path: 'index.html', message: 'contains an unresolved template placeholder' });
  }

  // A static template may ship its CSS in a <style> block rather than a
  // stylesheet link; either is a styled page.
  if (
    !/<link\b[^>]*rel\s*=\s*["']stylesheet["']/i.test(html) &&
    !/<style\b/i.test(html)
  ) {
    issues.push({ path: 'index.html', message: 'does not link a stylesheet' });
  }

  const allowedHosts = new Set(
    (input.development?.allowedRemoteHosts ?? []).map((host) => host.toLowerCase()),
  );

  for (const reference of extractLocalReferences(html)) {
    if (REMOTE_REFERENCE.test(reference)) {
      const host = referenceHost(reference);
      if (host && allowedHosts.has(host)) continue;

      issues.push({
        path: 'index.html',
        message: `references a remote asset '${reference}'`,
      });
      continue;
    }

    const clean = reference.split(/[?#]/)[0] as string;
    const assetPath = resolveInside(websiteDir, clean);
    if (!(await exists(assetPath))) {
      issues.push({
        path: 'index.html',
        message: `referenced local asset '${reference}' is missing`,
      });
    }
  }

  if (input.development) {
    const expected = input.development;
    const lowered = html.toLowerCase();

    if (!lowered.includes(expected.businessName.trim().toLowerCase())) {
      issues.push({
        path: 'index.html',
        message: `does not contain the business name '${expected.businessName}'`,
      });
    }

    const phone = digitsOnly(expected.phone);
    if (phone.length > 0 && !digitsOnly(html).includes(phone)) {
      issues.push({
        path: 'index.html',
        message: `does not use the business number '${expected.phone}'`,
      });
    }

    for (const forbidden of expected.forbiddenStrings) {
      const token = forbidden.trim().toLowerCase();
      if (token.length > 0 && lowered.includes(token)) {
        issues.push({
          path: 'index.html',
          message: `still contains the template identity '${forbidden}'`,
        });
      }
    }
  }

  if (issues.length > 0) throw new ArtifactValidationError('development', issues);

  return {
    report,
    websiteDir,
    entryPoint: join(websiteDir, report.entryPoint),
    files: report.files,
  };
}
