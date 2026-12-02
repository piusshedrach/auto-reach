import { randomBytes } from 'node:crypto';

/**
 * Prefixed, opaque identifiers. Prefixes make logs and error messages readable
 * and let validators reject a conversation id where a business id is expected.
 *
 * Never derive an id from a business name, phone number, or filename.
 */
export function newId(prefix: string, bytes = 12): string {
  return `${prefix}_${randomBytes(bytes).toString('hex')}`;
}

export const ids = {
  business: () => newId('biz'),
  import: () => newId('imp'),
  conversation: () => newId('cnv'),
  message: () => newId('msg'),
  task: () => newId('tsk'),
  execution: () => newId('exe'),
  pipelineRun: () => newId('run'),
  deployment: () => newId('dep'),
  asset: () => newId('ast'),
  event: () => newId('evt'),
  outbox: () => newId('obx'),
  sendAttempt: () => newId('snd'),
  optOut: () => newId('opt'),
  researchPackage: () => newId('rsp'),
} as const;
