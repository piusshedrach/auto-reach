import { describe, expect, it } from 'vitest';
import {
  extractText,
  normalizeInbound,
  phoneFromJid,
  toJid,
} from '../../src/providers/whatsapp/normalize.js';

describe('WhatsApp JIDs', () => {
  it('maps an E.164 number to a user JID', () => {
    expect(toJid('+2348031234567')).toBe('2348031234567@s.whatsapp.net');
    expect(toJid('2348031234567')).toBe('2348031234567@s.whatsapp.net');
    expect(toJid('+234 803 123 4567')).toBe('2348031234567@s.whatsapp.net');
  });

  it('refuses a national-format number instead of inventing a country', () => {
    // A leading zero is the Nigerian national prefix: E.164 never carries it.
    expect(toJid('08031234567')).toBeNull();
    expect(toJid('')).toBeNull();
    expect(toJid('+234-OPS')).toBeNull();
    expect(toJid('+234')).toBeNull();
  });

  it('reads a user JID back as E.164, dropping the device suffix', () => {
    expect(phoneFromJid('2348031234567@s.whatsapp.net')).toBe('+2348031234567');
    expect(phoneFromJid('2348031234567:12@s.whatsapp.net')).toBe('+2348031234567');
  });

  it('refuses groups, broadcasts, channels, and malformed JIDs', () => {
    expect(phoneFromJid('120363000000000000@g.us')).toBeNull();
    expect(phoneFromJid('status@broadcast')).toBeNull();
    expect(phoneFromJid('120363000000000000@newsletter')).toBeNull();
    expect(phoneFromJid('nonsense')).toBeNull();
  });
});

describe('WhatsApp message text', () => {
  it('reads every common text-bearing field', () => {
    expect(extractText({ conversation: 'hello' })).toBe('hello');
    expect(extractText({ extendedTextMessage: { text: 'quoted reply' } })).toBe('quoted reply');
    expect(extractText({ imageMessage: { caption: 'our shop' } })).toBe('our shop');
    expect(extractText({ videoMessage: { caption: 'tour' } })).toBe('tour');
    expect(extractText({ documentMessage: { caption: 'price list' } })).toBe('price list');
  });

  it('returns null for media without a caption and for empty text', () => {
    expect(extractText({ imageMessage: {} })).toBeNull();
    expect(extractText({ conversation: '   ' })).toBeNull();
    expect(extractText(null)).toBeNull();
    expect(extractText('text')).toBeNull();
  });
});

describe('normalizeInbound', () => {
  const raw = {
    key: {
      id: 'wamid.1',
      remoteJid: '2348031234567@s.whatsapp.net',
      fromMe: false,
    },
    message: { conversation: 'Yes, send the sample' },
    messageTimestamp: 1_763_000_000,
  };

  it('produces an application-owned incoming message', () => {
    const outcome = normalizeInbound({ provider: 'baileys-whatsapp', raw });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.message).toMatchObject({
      provider: 'baileys-whatsapp',
      providerMessageId: 'wamid.1',
      fromPhone: '+2348031234567',
      text: 'Yes, send the sample',
      messageType: 'text',
      simulated: false,
    });
    // Provider timestamps are seconds; the application stores milliseconds.
    expect(outcome.message.receivedAt.getTime()).toBe(1_763_000_000_000);
  });

  it('ignores our own messages, groups, and status broadcasts', () => {
    expect(
      normalizeInbound({ provider: 'p', raw: { ...raw, key: { ...raw.key, fromMe: true } } }),
    ).toEqual({ ok: false, reason: 'from_me' });

    expect(
      normalizeInbound({
        provider: 'p',
        raw: { ...raw, key: { ...raw.key, remoteJid: '120363000000000000@g.us' } },
      }),
    ).toEqual({ ok: false, reason: 'group' });

    expect(
      normalizeInbound({
        provider: 'p',
        raw: { ...raw, key: { ...raw.key, remoteJid: 'status@broadcast' } },
      }),
    ).toEqual({ ok: false, reason: 'broadcast' });
  });

  it('rejects a message with no readable text or no sender', () => {
    expect(
      normalizeInbound({ provider: 'p', raw: { ...raw, message: { imageMessage: {} } } }),
    ).toEqual({ ok: false, reason: 'no_text' });

    expect(normalizeInbound({ provider: 'p', raw: { ...raw, key: null } })).toEqual({
      ok: false,
      reason: 'no_sender',
    });
  });

  it('falls back to the injected clock when the provider sends no timestamp', () => {
    const outcome = normalizeInbound({
      provider: 'p',
      raw: { ...raw, messageTimestamp: null },
      now: () => Date.parse('2026-01-01T00:00:00.000Z'),
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.message.receivedAt.toISOString()).toBe('2026-01-01T00:00:00.000Z');
  });
});
