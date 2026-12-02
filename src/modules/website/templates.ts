/**
 * Website template registry (plan §12.1).
 *
 * A template is code plus content that the application owns. The coding agent
 * may customize a *copy* of it, but it may not pick a template freely or edit
 * the template in place: the registry names one directory, and the development
 * stage copies it into the business workspace.
 *
 * `originalIdentity` exists so the validator can prove the customization
 * actually happened: a generated site that still mentions the template
 * business's name or phone number has not been personalized.
 */

export interface TemplateIdentity {
  /** Full business name used in the template's copy and metadata. */
  brandName: string;
  /** Short wordmark shown beside the logo. */
  wordmark: string;
  /** E.164 phone number the template's links and contact text use. */
  phone: string;
}

export interface WebsiteTemplate {
  id: string;
  name: string;
  /** Business categories this template fits. Matched case-insensitively. */
  categories: readonly string[];
  framework: string;
  /** Directory relative to the project root. Never inside a workspace. */
  sourceDirectory: string;
  entryPoint: string;
  /** Substitutions the template requires before it can be published. */
  requiredFields: readonly string[];
  buildCommand: string;
  validationCommand: string;
  requiredEnvVars: readonly string[];
  /**
   * CDN hosts the template itself depends on (fonts, icon library, CSS
   * framework, template stock imagery). Business content must never add a
   * remote host of its own; the validator only allows what is declared here.
   */
  allowedRemoteHosts: readonly string[];
  originalIdentity: TemplateIdentity;
  version: string;
}

export const WEBSITE_TEMPLATES: readonly WebsiteTemplate[] = [
  {
    id: 'dental-static',
    name: 'Dental clinic — static site',
    categories: ['dental', 'dentist', 'dentistry', 'dental clinic', 'dental services'],
    framework: 'static-html',
    sourceDirectory: 'site-template/template',
    entryPoint: 'index.html',
    requiredFields: ['businessName', 'phone', 'logo'],
    buildCommand: 'static-copy',
    validationCommand: 'validateDevelopmentArtifact',
    requiredEnvVars: [],
    allowedRemoteHosts: [
      'fonts.googleapis.com',
      'fonts.gstatic.com',
      'cdnjs.cloudflare.com',
      'cdn.tailwindcss.com',
      'lh3.googleusercontent.com',
    ],
    originalIdentity: {
      brandName: 'Peniel Dental Clinic',
      wordmark: 'Peniel',
      phone: '+2348116777228',
    },
    version: '1.0.0',
  },
];

export const DEFAULT_TEMPLATE_ID = 'dental-static';

export function getTemplate(templateId: string): WebsiteTemplate | null {
  return WEBSITE_TEMPLATES.find((template) => template.id === templateId) ?? null;
}

export function requireTemplate(templateId: string): WebsiteTemplate {
  const template = getTemplate(templateId);
  if (!template) {
    throw new Error(`Unknown website template '${templateId}'`);
  }
  return template;
}

/**
 * Pick the template for a business category. Selection is deterministic so a
 * retry or a resumed run cannot land on a different site.
 */
export function selectTemplate(category: string | null | undefined): WebsiteTemplate {
  const value = (category ?? '').trim().toLowerCase();

  if (value.length > 0) {
    const match = WEBSITE_TEMPLATES.find((template) =>
      template.categories.some((candidate) => value.includes(candidate)),
    );
    if (match) return match;
  }

  return requireTemplate(DEFAULT_TEMPLATE_ID);
}
