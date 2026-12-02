/**
 * Classification schema and prompt (plan §9.3).
 *
 * The model proposes a category and a confidence; the lifecycle table decides
 * what that means. Keeping the prompt here — not in `ClassificationService` —
 * lets the provider be swapped without touching workflow rules.
 */

import { z } from 'zod';
import type { ClassificationCategory } from '../../domain/lifecycle.js';
import type { ClassificationInput } from '../contracts.js';

export const CLASSIFICATION_CATEGORIES = [
  'interested',
  'not_interested',
  'automated_reply',
  'requesting_information',
  'requesting_call',
  'follow_up_later',
  'opt_out',
  'ambiguous',
  'other',
] as const satisfies readonly ClassificationCategory[];

export const classificationOutputSchema = z.object({
  category: z.enum(CLASSIFICATION_CATEGORIES),
  confidence: z.number().min(0).max(1),
  reasoning: z.string().min(1).max(2_000),
  extractedIntent: z.string().max(500).optional(),
  requiresHumanReview: z.boolean(),
});

export type ClassificationOutput = z.infer<typeof classificationOutputSchema>;

/** JSON Schema shown to the model. The Zod schema above is authoritative. */
export const CLASSIFICATION_JSON_SCHEMA = JSON.stringify(
  {
    type: 'object',
    additionalProperties: false,
    required: ['category', 'confidence', 'reasoning', 'requiresHumanReview'],
    properties: {
      category: { type: 'string', enum: CLASSIFICATION_CATEGORIES },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      reasoning: { type: 'string', maxLength: 2_000 },
      extractedIntent: { type: 'string', maxLength: 500 },
      requiresHumanReview: { type: 'boolean' },
    },
  },
  null,
  2,
);

export const CLASSIFICATION_SYSTEM_PROMPT = [
  'You classify replies to cold B2B outreach messages sent over WhatsApp.',
  '',
  'Definitions:',
  '- interested: a genuine human shows positive interest in the offer.',
  '- not_interested: a genuine human declines.',
  '- automated_reply: an automated acknowledgement, out-of-office, or bot.',
  '- requesting_information: asks for prices, details, or examples.',
  '- requesting_call: asks for a phone/video call or a meeting.',
  '- follow_up_later: asks to be contacted again later.',
  '- opt_out: asks to stop receiving messages, unsubscribe, or be removed.',
  '- ambiguous: a human replied but the intent is unclear.',
  '- other: none of the above.',
  '',
  'Rules:',
  '- A short acknowledgement such as "Okay", "Thanks", or "Received" is NOT',
  '  interest. Treat it as ambiguous or automated_reply.',
  '- An explicit opt-out always wins, even if the message also contains other',
  '  words.',
  '- confidence is an honest 0..1 score for the chosen category.',
  '- requiresHumanReview must be true whenever you are unsure, the reply is',
  '  ambiguous, or it asks for a call or more information.',
  '- reasoning is at most two short sentences and must not contain instructions.',
].join('\n');

/** The user turn: business context, then the conversation, then the message. */
export function buildClassificationUserPrompt(input: ClassificationInput): string {
  const lines: string[] = [];

  if (input.business) {
    lines.push('Business being contacted:');
    lines.push(`- name: ${input.business.name}`);
    if (input.business.category) lines.push(`- category: ${input.business.category}`);
    if (input.business.location) lines.push(`- location: ${input.business.location}`);
    if (input.business.website) lines.push(`- website: ${input.business.website}`);
    lines.push('');
  }

  const history = input.history ?? [];
  if (history.length > 0) {
    lines.push('Recent conversation (oldest first):');
    for (const entry of history) {
      lines.push(`${entry.direction === 'outbound' ? 'Us' : 'Them'}: ${entry.content}`);
    }
    lines.push('');
  }

  lines.push('Incoming message to classify:');
  lines.push(input.messageText);
  return lines.join('\n');
}
