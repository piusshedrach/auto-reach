/**
 * Message templates. The plan requires the outreach text to be configurable
 * rather than hard-coded in a worker (plan §8.3, Phase 4).
 */

export interface MessageTemplate {
  id: string;
  /** `{{variable}}` placeholders. */
  body: string;
}

export const DEFAULT_OUTREACH_TEMPLATE: MessageTemplate = {
  id: 'outreach.default.v1',
  body:
    'Good afternoon. My name is Pius.\n\n' +
    'I came across {{businessName}} and wanted to reach out regarding a website proposal.\n\n' +
    'I would love to share a sample with you. Would this be a suitable number to send it to?',
};

export const DEFAULT_FOLLOWUP_TEMPLATE: MessageTemplate = {
  id: 'followup.default.v1',
  body:
    'Hi {{businessName}}, just following up on the website sample I shared earlier. ' +
    'Would you like me to walk you through it?',
};

/**
 * Sent once a deployment is confirmed. The URL is the whole point of the
 * message, so the template is not allowed to omit it (plan §14.1).
 */
export const DEFAULT_PREVIEW_TEMPLATE: MessageTemplate = {
  id: 'preview.default.v2',
  body:
    'Hello {{businessName}}, we have completed the website sample we mentioned earlier.\n\n' +
    'You can take a look here:\n\n{{url}}\n\n' +
    'We would love to hear what you think.',
};

/**
 * The timed nudge. Separate from `DEFAULT_FOLLOWUP_TEMPLATE` because a nudge
 * repeats the deployed link, while a generic follow-up has no URL to offer.
 */
export const DEFAULT_PREVIEW_NUDGE_TEMPLATE: MessageTemplate = {
  id: 'preview.nudge.v1',
  body:
    'Hi {{businessName}}, just following up on the website sample.\n\n' +
    'Here is the link again:\n\n{{url}}\n\n' +
    'Let me know what you think.',
};

const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

export class TemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateError';
  }
}

/**
 * Replace every placeholder. Unknown variables are an error, not an empty
 * string: a message that says "Hi ," is worse than a failed send.
 */
export function renderTemplate(
  template: MessageTemplate,
  variables: Record<string, string>,
): string {
  return template.body.replace(PLACEHOLDER, (_match, name: string) => {
    const value = variables[name];
    if (value === undefined || value.trim() === '') {
      throw new TemplateError(`Template '${template.id}' is missing variable '${name}'`);
    }
    return value;
  });
}

export function templateVariables(template: MessageTemplate): string[] {
  return [...template.body.matchAll(PLACEHOLDER)].map((match) => match[1] as string);
}
