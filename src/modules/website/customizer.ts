import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import type { WebsiteTemplate } from './templates.js';

/**
 * Deterministic template customization (plan §12.3).
 *
 * The user's brief is deliberately narrow: take the provided website template
 * and change only
 *
 *   1. the business name,
 *   2. the contact details — the pipeline's WhatsApp phone number,
 *   3. the assets research extracted — the logo and, when available, a founder
 *      photograph.
 *
 * This module performs exactly those substitutions. It never redesigns the
 * page, never rewrites copy unrelated to the business identity, and never
 * fetches anything. The template directory is copied, never modified in place.
 */

export interface CustomizeBusiness {
  /** The validated business name. */
  name: string;
  /** E.164 WhatsApp number the pipeline used to reach the business. */
  phone: string;
  email?: string | null;
  address?: string | null;
}

export interface CustomizeAsset {
  /** Absolute path to the researched asset, inside the business workspace. */
  path: string;
  /** Founder name and role used to replace the template person's card. */
  name?: string | null;
  role?: string | null;
}

export interface CustomizeTemplateInput {
  template: WebsiteTemplate;
  /** Absolute `website/` directory of the business workspace. */
  websiteDir: string;
  business: CustomizeBusiness;
  logo?: CustomizeAsset | null;
  founder?: CustomizeAsset | null;
}

export interface CustomizeCheck {
  name: string;
  passed: boolean;
  detail: string | null;
}

export interface CustomizeTemplateResult {
  /** Website-relative POSIX paths of every produced file. */
  files: string[];
  checks: CustomizeCheck[];
}

/** The template source is read from the project root, never from a workspace. */
export function templateDirectory(template: WebsiteTemplate): string {
  return resolve(process.cwd(), template.sourceDirectory);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function phoneDigits(e164: string): string {
  return e164.replace(/\D/g, '');
}

/** `+2348116777228` → `+234 811 677 7228`; other numbers are left as E.164. */
function displayPhone(e164: string): string {
  const digits = phoneDigits(e164);
  if (digits.startsWith('234') && digits.length === 13) {
    return `+234 ${digits.slice(3, 6)} ${digits.slice(6, 9)} ${digits.slice(9)}`;
  }
  return e164;
}

function imageExtension(path: string): string {
  const extension = extname(path).toLowerCase();
  const allowed = new Set(['.png', '.jpg', '.jpeg', '.webp', '.svg', '.gif']);
  return allowed.has(extension) ? extension : '.png';
}

function monogramSvg(name: string): string {
  const initials = name
    .split(/\s+/)
    .map((part) => part[0] ?? '')
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="${escapeHtml(
    name,
  )}"><rect width="64" height="64" rx="14" fill="#0f766e"/><text x="32" y="41" text-anchor="middle" font-family="system-ui, sans-serif" font-size="24" fill="#ffffff">${escapeHtml(
    initials,
  )}</text></svg>\n`;
}

async function listFiles(root: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(root, prefix), { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await listFiles(root, relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }

  return files.sort();
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function substituteIdentity(
  html: string,
  input: CustomizeTemplateInput,
  logoReference: string,
  founder: CustomizeAsset | null,
): string {
  const { template, business } = input;
  const identity = template.originalIdentity;
  const name = business.name.trim();
  const escapedName = escapeHtml(name);

  let output = html;

  // URL-encoded occurrences (WhatsApp prefill text) before the plain copy.
  output = output.split(encodeURIComponent(identity.brandName)).join(encodeURIComponent(name));

  // The old brand name, longest form first, then the short wordmark.
  output = output.split(identity.brandName).join(escapedName);
  output = output.split(`>${identity.wordmark}<`).join(`>${escapedName}<`);

  // Contact details: formatted text, then every wa.me / tel: occurrence.
  output = output.split(displayPhone(identity.phone)).join(displayPhone(business.phone));
  output = output
    .split(phoneDigits(identity.phone))
    .join(phoneDigits(business.phone));

  // Absolute URLs that pointed at the template business's old deployment.
  output = output.replace(/\s*<meta\s+property=["']og:url["'][^>]*>/gi, '');
  output = output.replace(/https?:\/\/penieldenta1clinic\.vercel\.app\//gi, '');
  output = output.replace(/https?:\/\/penieldentalclinic\.vercel\.app\//gi, '');

  // Assets.
  output = output.split('assets/logo.png').join(logoReference);
  if (founder) {
    const founderReference = founder.path;
    output = output.split('images/image.png').join(founderReference);
    if (founder.name) output = output.split('Dr. Daniel Okoye').join(escapeHtml(founder.name));
    if (founder.role) output = output.split('Lead Dentist').join(escapeHtml(founder.role));
  }

  return output;
}

export async function customizeTemplate(
  input: CustomizeTemplateInput,
): Promise<CustomizeTemplateResult> {
  const source = templateDirectory(input.template);
  if (!(await exists(join(source, input.template.entryPoint)))) {
    throw new Error(
      `Template '${input.template.id}' is missing ${input.template.entryPoint} in ${source}`,
    );
  }

  // Start from a clean copy so a retry cannot inherit an older build's files.
  await rm(input.websiteDir, { recursive: true, force: true });
  await mkdir(input.websiteDir, { recursive: true });
  await cp(source, input.websiteDir, { recursive: true });

  // Logo: the researched logo when there is one, otherwise a monogram built
  // from the business name. The template's logo must never survive.
  let logoReference = 'assets/logo.png';
  const logoAsset = input.logo ?? null;
  if (logoAsset) {
    const extension = imageExtension(logoAsset.path);
    logoReference = `assets/logo${extension}`;
    await cp(logoAsset.path, join(input.websiteDir, logoReference));
  } else {
    logoReference = 'assets/logo.svg';
    await writeFile(join(input.websiteDir, logoReference), monogramSvg(input.business.name), 'utf8');
  }

  // Founder photograph (optional): research often cannot verify one.
  let founder: CustomizeAsset | null = null;
  if (input.founder) {
    const extension = imageExtension(input.founder.path);
    const reference = `images/founder${extension}`;
    await cp(input.founder.path, join(input.websiteDir, reference));
    founder = { ...input.founder, path: reference };
  }

  for (const file of await listFiles(input.websiteDir)) {
    if (!file.toLowerCase().endsWith('.html')) continue;

    const path = join(input.websiteDir, file);
    const html = await readFile(path, 'utf8');
    await writeFile(
      path,
      substituteIdentity(html, input, logoReference, founder),
      'utf8',
    );
  }

  const files = await listFiles(input.websiteDir);
  const entryHtml = await readFile(
    join(input.websiteDir, input.template.entryPoint),
    'utf8',
  );

  const identity = input.template.originalIdentity;
  const logoPresent = files.includes(logoReference);

  const checks: CustomizeCheck[] = [
    {
      name: 'template_copied',
      passed: true,
      detail: `copied '${input.template.id}' into website/`,
    },
    {
      name: 'business_name_applied',
      passed:
        entryHtml.includes(escapeHtml(input.business.name.trim())) &&
        !entryHtml.includes(identity.brandName),
      detail: entryHtml.includes(identity.brandName)
        ? `the template business name '${identity.brandName}' is still present`
        : `business name '${input.business.name}' applied`,
    },
    {
      name: 'whatsapp_number_applied',
      passed:
        entryHtml.includes(phoneDigits(input.business.phone)) &&
        !entryHtml.includes(phoneDigits(identity.phone)),
      detail: entryHtml.includes(phoneDigits(identity.phone))
        ? `the template phone '${identity.phone}' is still present`
        : `contact number '${input.business.phone}' applied`,
    },
    {
      name: 'logo_applied',
      passed: logoPresent || entryHtml.includes('assets/logo.png'),
      detail: logoPresent
        ? `logo written to '${logoReference}'`
        : 'no logo asset was produced',
    },
  ];

  if (founder) {
    checks.push({
      name: 'founder_image_applied',
      passed: entryHtml.includes(founder.path),
      detail: `founder photograph written to '${founder.path}'`,
    });
  }

  return { files, checks };
}
