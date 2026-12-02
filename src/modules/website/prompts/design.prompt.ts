/**
 * Pre-design prompt (plan §12.2), constrained to the provided template.
 *
 * The design stage is not an invitation to redesign the template. It selects
 * the content and the two researched assets the development stage will swap
 * into the template, and records them in `design/design-package.json`.
 */

export interface DesignPromptInput {
  businessId: string;
  workspaceDir: string;
  businessName: string;
  category: string | null;
  city: string | null;
  researchArtifact: string;
  templateId: string;
  templateName: string;
}

export const DESIGN_PACKAGE_PATH = 'design/design-package.json';

function display(value: string | null): string {
  return value && value.trim().length > 0 ? value : 'unknown';
}

export function renderDesignInstructions(input: DesignPromptInput): string {
  return [
    'You are the pre-design agent for Auto-Reach.',
    '',
    'The website is built from an existing template. Your job is to read the',
    'validated research package and produce the design package the development',
    'stage will apply to that template. Do not redesign the template, do not',
    'invent content, and do not add new sections.',
    '',
    '## Assigned business',
    '',
    `- business id: ${input.businessId}`,
    `- name: ${input.businessName}`,
    `- category: ${display(input.category)}`,
    `- city: ${display(input.city)}`,
    `- workspace: ${input.workspaceDir}`,
    `- template: ${input.templateId} (${input.templateName})`,
    '',
    '## Input',
    '',
    `Read \`${input.researchArtifact}\` and use only facts it contains. If a fact is`,
    'not in the package, leave the corresponding field null; never fill a gap with',
    'a guess.',
    '',
    '## Required artifact',
    '',
    `Write \`${DESIGN_PACKAGE_PATH}\` with this shape:`,
    '',
    '```json',
    '{',
    '  "schemaVersion": 1,',
    `  "businessId": "${input.businessId}",`,
    '  "simulated": false,',
    '  "provider": "<your runtime name>",',
    '  "generatedAt": "<ISO-8601>",',
    '  "site": { "title": "...", "tagline": "...", "description": "...", "language": "en" },',
    '  "theme": { "primaryColor": "#rrggbb", "secondaryColor": "#rrggbb", "accentColor": "#rrggbb", "headingFont": "...", "bodyFont": "..." },',
    '  "content": {',
    '    "hero": { "heading": "...", "subheading": "...", "ctaLabel": "..." },',
    '    "about": "<at least 40 characters>",',
    '    "services": [{ "title": "...", "description": "..." }],',
    '    "contact": { "phone": "...", "email": null, "address": null },',
    '    "footer": "..."',
    '  },',
    '  "images": [],',
    '  "sections": ["hero", "about", "services", "contact"]',
    '}',
    '```',
    '',
    '## Assets',
    '',
    'Research extracts exactly two kinds of asset: the business logo and, when',
    'one is publicly verifiable, a founder photograph. List only those in',
    '`images[]`, using the exact `localPath` values from the research package:',
    '',
    '- the logo: `{ "role": "logo", "assetPath": "<research asset path>", "alt": "<business name> logo" }`',
    '- the founder, only if the research package has a verified management asset:',
    '  `{ "role": "founder", "assetPath": "<research asset path>", "alt": "<person name>" }`',
    '',
    'Do not reference remote URLs. Every path in `images[]` must exist inside the',
    'workspace, because the backend checks it on disk.',
    '',
    '## Done',
    '',
    'Write the file, then finish the turn. Do not claim success: the orchestrator',
    'validates the design package and decides whether the stage advances.',
  ].join('\n');
}
