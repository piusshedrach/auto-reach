/**
 * Reusable research prompt (plan §11.2).
 *
 * The instructions are provider-independent: any runner that hands the rendered
 * text to an agent gets the same contract. Provider-specific callback details
 * (execution id, token, URLs) are added by the runner to the task file, not
 * baked in here, because they only exist after the execution is created.
 */

export interface ResearchPromptFacts {
  name: string;
  category: string | null;
  city: string | null;
  website: string | null;
  phone: string | null;
  email: string | null;
  location: string | null;
}

export interface ResearchPromptInput {
  businessId: string;
  workspaceDir: string;
  knownFacts: ResearchPromptFacts;
}

export const RESEARCH_PACKAGE_PATH = 'research/research-package.json';
export const RESEARCH_NOTES_PATH = 'research/notes.md';
export const RESEARCH_REVIEW_PATH = 'research/review-request.json';

function display(value: string | null): string {
  return value && value.trim().length > 0 ? value : 'unknown';
}

export function renderResearchInstructions(input: ResearchPromptInput): string {
  const { knownFacts: facts } = input;

  return [
    'You are the business research agent for Auto-Reach.',
    '',
    'Investigate one business and produce a structured research package that a',
    'website designer can use without repeating your work. Research the real world:',
    'do not treat the imported row as truth, and do not invent anything.',
    '',
    '## Assigned business',
    '',
    `- business id: ${input.businessId}`,
    `- name: ${facts.name}`,
    `- imported category: ${display(facts.category)}`,
    `- imported city: ${display(facts.city)}`,
    `- imported website: ${display(facts.website)}`,
    `- imported phone: ${display(facts.phone)}`,
    `- imported email: ${display(facts.email)}`,
    `- imported location: ${display(facts.location)}`,
    `- workspace: ${input.workspaceDir}`,
    '',
    '## What to find',
    '',
    '- Official business name, description, category, and the services it offers.',
    '- Location(s) and public contact details (phone, email, address).',
    '- Official website and official social profiles.',
    '- The business logo, identifiable brand colours, and a founder photograph',
    '  with their name and role, but only where publicly verifiable. The website',
    '  template uses exactly two kinds of asset: the logo and an optional founder',
    '  photograph, so do not download facility or other stock imagery.',
    '- Anything else that would make the business website accurate and specific.',
    '',
    'Prefer official sources: the business website, its own social accounts,',
    'official registries, and reputable directories. Reviews and third-party',
    'listings are useful context, not proof of identity.',
    '',
    '## Sources and claims',
    '',
    'Every important claim needs a source reference in `sources[]`. Each source',
    'records: url, title, sourceType (official_website | social_profile |',
    'directory | review | news | other), retrievedAt (ISO-8601), claimsSupported',
    '(the specific claims it backs), notes (verification notes), and',
    'verificationStatus (verified | inferred | unavailable | conflicting).',
    '',
    'When sources disagree, record both and mark the claim conflicting. Never',
    'choose a convenient value silently.',
    '',
    '## Required artifacts',
    '',
    `1. \`${RESEARCH_PACKAGE_PATH}\` — the machine-readable package (shape below).`,
    `2. \`${RESEARCH_NOTES_PATH}\` — what you checked, what you could not verify,`,
    '   and any conflicts. A short paragraph is enough; it must be real notes.',
        '- Downloaded images go under `assets/logo/` or `assets/management/`. List',
    '  each one in `assets[]` with `assetType` `logo` or `founder`, its relative',
    '  path, and its verification status. Do not download anything else.',
    '',
    'Do not fabricate information or assets. Do not present an unofficial image',
    'as an official company asset. Never pass an AI-generated image off as a',
    'photograph of the real business or its staff.',
    '',
    '## Package shape',
    '',
    '```json',
    '{',
    '  "schemaVersion": 1,',
    `  "businessId": "${input.businessId}",`,
    '  "simulated": false,',
    '  "provider": "<your runtime name>",',
    '  "generatedAt": "<ISO-8601>",',
    '  "summary": "<at least one sentence>",',
    '  "facts": { "name": "...", "category": "...|null", "city": "...|null", "website": "...|null" },',
    '  "website": "https://... | null",',
    '  "contact": { "phone": "...|null", "email": "...|null", "address": "...|null" },',
    '  "services": [{ "name": "...", "description": "...|null" }],',
    '  "brand": { "tone": "...", "colors": ["#rrggbb"], "confidence": "verified|inferred|unknown", "logoAssetPath": "assets/logo/... | null" },',
    '  "sources": [{ "url": "https://...", "title": "...", "sourceType": "official_website", "retrievedAt": "<ISO-8601>", "claimsSupported": ["..."], "notes": "...|null", "verificationStatus": "verified" }],',
    '  "assets": [{ "assetType": "logo|founder", "localPath": "assets/logo/...", "sourceUrl": "https://... | null", "mimeType": "image/png | null", "verificationStatus": "verified" }],',
    '  "management": [{ "name": "...", "role": "...|null", "sourceUrl": "https://... | null" }],',
    '  "socialProfiles": [{ "platform": "...", "url": "https://..." }],',
    '  "verification": { "status": "complete|partial", "missingInformation": [] },',
    '  "recommendedSections": ["hero", "about", "services", "contact"]',
    '}',
    '```',
    '',
    '`brand.colors` may be empty when no colour can be identified. At least one',
    'source is mandatory. `recommendedSections` may be empty.',
    '',
    '## Verification status',
    '',
    'Use `"status": "complete"` only when the category, the location, and every',
    'claim you rely on are supported by a listed source. Otherwise use `"partial"`',
    'and list what is missing in `missingInformation`.',
    '',
    'A partial package is parked for human review and does not advance to design.',
    'A package that fails schema validation is rejected as a failed attempt.',
    '',
    '## Requesting a human decision',
    '',
    'If a human decision is required (conflicting official data, an unverifiable',
    'claim, permission to use an image), do one of:',
    '',
    '- If the task file includes callback credentials, POST the execution review',
    '  endpoint with a reason and the missing information;',
    `- otherwise write \`${RESEARCH_REVIEW_PATH}\` with`,
    '  `{ "reason": "...", "missingInformation": ["..."] }`.',
    '',
    'A review request parks the stage; it never advances it.',
    '',
    '## Done',
    '',
    'Write the files, then finish the turn. Do not claim success: the orchestrator',
    'validates the artifacts and decides whether the stage advances.',
  ].join('\n');
}
