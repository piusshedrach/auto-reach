/**
 * Development prompt (plan §12.3–§12.5), constrained to the provided template.
 *
 * The agent copies the template and performs the three substitutions the
 * operator asked for. It does not redesign, re-theme, rewrite unrelated copy, or
 * add dependencies. The backend then re-checks the result independently; the
 * build report the agent writes is a claim, not a verdict.
 */

export interface DevelopmentPromptInput {
  businessId: string;
  workspaceDir: string;
  businessName: string;
  phone: string;
  email: string | null;
  address: string | null;
  templateId: string;
  templateName: string;
  templateDirectory: string;
  entryPoint: string;
  designArtifact: string;
  repairAttempt: number;
}

export const BUILD_REPORT_PATH = 'website/build-report.json';

export function renderDevelopmentInstructions(input: DevelopmentPromptInput): string {
  const repair =
    input.repairAttempt > 0
      ? [
          '',
          `This is repair attempt ${input.repairAttempt}. Start from a clean copy of the`,
          'template and apply the substitutions again; do not patch the previous build.',
        ]
      : [];

  return [
    'You are the website development agent for Auto-Reach.',
    '',
    'Build the business website from the provided template. The task is narrow:',
    'update the business name, update the contact details to the WhatsApp number',
    'below, and swap in the researched logo and founder photograph. Do not',
    'redesign the page, re-theme it, rewrite sections that are not about this',
    'business, or add new dependencies.',
    '',
    '## Assigned business',
    '',
    `- business id: ${input.businessId}`,
    `- name: ${input.businessName}`,
    `- WhatsApp / contact phone: ${input.phone}`,
    `- email: ${input.email ?? 'none'}`,
    `- address: ${input.address ?? 'not supplied'}`,
    `- workspace: ${input.workspaceDir}`,
    ...repair,
    '',
    '## Template',
    '',
    `- id: ${input.templateId}`,
    `- name: ${input.templateName}`,
    `- source directory: ${input.templateDirectory}`,
    `- entry point: ${input.entryPoint}`,
    '',
    `Copy the template directory into \`website/\` inside the workspace. Copy it`,
    'file by file; never edit the template directory itself and never delete',
    'template images you are not replacing.',
    '',
    '## Substitutions',
    '',
    '1. Business name — replace every occurrence of the template business name and',
    '   its short wordmark, including the document title, Open Graph and Twitter',
    '   metadata, logo alt text, headers, footer, copyright line, WhatsApp prefill',
    '   text, and body copy that names the old business.',
    '2. Contact — every `wa.me/<number>` link, `tel:<number>` link, and displayed',
    `   phone number must use the business's number, ${input.phone} (digits only in`,
    '   `wa.me`, E.164 with the leading `+` in `tel:`). If the research package',
    '   supplies an address or email, use it; otherwise remove the stale template',
    '   value rather than leaving another business\'s details in place.',
    '3. Assets — read the design package at',
    `   \`${input.designArtifact}\` and use the asset whose role is \`logo\``,
    '   as the logo. If an asset with role `founder` exists, use it for the team',
    '   section photograph and replace the template person\'s name and role with',
    '   the researched values. If there is no logo asset, generate a neutral',
    '   monogram from the business name rather than keeping the template logo.',
    '',
    'Do not keep any reference to the template business: its name, phone number,',
    'email, address, or deployed domain. Those are another business\'s identity.',
    '',
    '## Build report',
    '',
    `Write \`${BUILD_REPORT_PATH}\`:`,
    '',
    '```json',
    '{',
    '  "schemaVersion": 1,',
    `  "businessId": "${input.businessId}",`,
    '  "simulated": false,',
    '  "provider": "<your runtime name>",',
    '  "builtAt": "<ISO-8601>",',
    `  "entryPoint": "${input.entryPoint}",`,
    '  "files": ["index.html", "assets/logo.png", "..."],',
    '  "checks": [{ "name": "business_name_applied", "passed": true, "detail": null }],',
    '  "ok": true',
    '}',
    '```',
    '',
    '`files` must list every file you produced, relative to `website/`. Every',
    'listed file must exist on disk. If a check failed, set `ok` to false instead',
    'of reporting success.',
    '',
    '## Rules',
    '',
    '- Do not reference a remote asset that the template does not already load.',
    '  The template\'s own CDN dependencies (fonts, icons, CSS framework) are',
    '  allowed; a remote image or script you add is not.',
    '- Do not leave unresolved placeholders such as `{{businessName}}`.',
    '- All business images must be local files inside `website/`.',
    '',
    '## Done',
    '',
    'Write the website and the build report, then finish the turn. Do not claim',
    'success: the orchestrator validates the output and decides whether the stage',
    'advances.',
  ].join('\n');
}
