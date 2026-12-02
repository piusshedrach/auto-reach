/**
 * WhatsApp address and payload normalisation.
 *
 * Provider-specific shapes stop at this module: the rest of the application
 * only ever sees E.164 phone numbers and `IncomingMessage` (plan Phase 4 §8.2,
 * "do not expose provider-specific message objects to business modules").
 *
 * Pure: no socket, no clock of its own, no I/O. Every branch here is covered by
 * `tests/providers/whatsapp-normalize.test.ts`.
 */

import type { IncomingMessage } from '../contracts.js';

/** The only JID suffix this application sends to. */
export const USER_JID_SUFFIX = '@s.whatsapp.net';

/**
 * E.164 digits to a WhatsApp user JID.
 *
 * Rejects a national-format number on purpose: `08031234567` would otherwise
 * become a JID in a country that does not exist. Import already normalises to
 * E.164 (D-17), so a leading zero here means something upstream is wrong.
 */
export function toJid(phone: string): string | null {
  const digits = phone.replace(/^\+/, '').replace(/[\s()-]/g, '');
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return `${digits}${USER_JID_SUFFIX}`;
}

/**
 * A user JID to `+E.164`, or `null` for anything that is not a person.
 *
 * Groups (`@g.us`), broadcast lists (`@broadcast`), and channels
 * (`@newsletter`) are not businesses and must never reach the inbound path.
 * The `:device` suffix is stripped: the same account sends from several devices.
 */
export function phoneFromJid(jid: string): string | null {
  if (!jid.endsWith(USER_JID_SUFFIX)) return null;
  const user = jid.slice(0, -USER_JID_SUFFIX.length).split(':')[0];
  if (!user || !/^[1-9]\d{7,14}$/.test(user)) return null;
  return `+${user}`;
}

/** Minimal structural view of a WhatsApp message, so tests need no protobufs. */
interface TextBearingMessage {
  conversation?: unknown;
  extendedTextMessage?: { text?: unknown } | null;
  imageMessage?: { caption?: unknown } | null;
  videoMessage?: { caption?: unknown } | null;
  documentMessage?: { caption?: unknown } | null;
}

function asText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * The text of a message, or `null` when the message has none.
 *
 * Media without a caption returns `null`: the classifier is text-only, and
 * guessing at an image is worse than recording that nothing was readable.
 */
export function extractText(message: unknown): string | null {
  if (typeof message !== 'object' || message === null) return null;
  const m = message as TextBearingMessage;

  return (
    asText(m.conversation) ??
    asText(m.extendedTextMessage?.text) ??
    asText(m.imageMessage?.caption) ??
    asText(m.videoMessage?.caption) ??
    asText(m.documentMessage?.caption)
  );
}

export interface RawInboundKey {
  id?: string | null;
  remoteJid?: string | null;
  fromMe?: boolean | null;
}

export interface RawInbound {
  key?: RawInboundKey | null;
  message?: unknown;
  /** Seconds since the epoch, as Baileys sends it (number or Long-like). */
  messageTimestamp?: number | { toNumber?: () => number } | null;
}

export type NormalizeRejection =
  | 'from_me'
  | 'no_sender'
  | 'group'
  | 'broadcast'
  | 'no_text'
  | 'no_id';

export type NormalizeOutcome =
  | { ok: true; message: IncomingMessage }
  | { ok: false; reason: NormalizeRejection };

export interface NormalizeInboundInput {
  provider: string;
  raw: RawInbound;
  /** Milliseconds. Injected so the result is deterministic in tests. */
  now?: () => number;
  simulated?: boolean;
}

function timestampToMs(value: RawInbound['messageTimestamp']): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value * 1000;
  if (value && typeof value === 'object' && typeof value.toNumber === 'function') {
    const seconds = value.toNumber();
    return Number.isFinite(seconds) ? seconds * 1000 : null;
  }
  return null;
}

/**
 * Normalise one inbound message, or explain why it is not actionable.
 *
 * A rejection is not an error: status updates, group chatter, and media without
 * captions are normal traffic that the workflow must ignore rather than store
 * as a reply from a business.
 */
export function normalizeInbound(input: NormalizeInboundInput): NormalizeOutcome {
  const { raw } = input;

  if (raw.key?.fromMe === true) return { ok: false, reason: 'from_me' };

  const jid = raw.key?.remoteJid;
  if (!jid) return { ok: false, reason: 'no_sender' };

  const fromPhone = phoneFromJid(jid);
  if (!fromPhone) {
    return { ok: false, reason: jid.endsWith('@g.us') ? 'group' : 'broadcast' };
  }

  const providerMessageId = raw.key?.id;
  if (typeof providerMessageId !== 'string' || providerMessageId.length === 0) {
    return { ok: false, reason: 'no_id' };
  }

  const text = extractText(raw.message);
  if (!text) return { ok: false, reason: 'no_text' };

  const receivedAtMs = timestampToMs(raw.messageTimestamp) ?? input.now?.() ?? Date.now();

  return {
    ok: true,
    message: {
      provider: input.provider,
      providerMessageId,
      fromPhone,
      text,
      messageType: 'text',
      receivedAt: new Date(receivedAtMs),
      simulated: input.simulated ?? false,
    },
  };
}
