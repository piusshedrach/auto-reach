import { describe, expect, it } from 'vitest';
import { isE164, normalisePhone } from '../../src/domain/phone.js';

function accepted(raw: string, expected: string): void {
  const result = normalisePhone(raw);
  expect(result.ok, `expected '${raw}' to be accepted, got ${JSON.stringify(result)}`).toBe(true);
  if (result.ok) expect(result.e164).toBe(expected);
}

function rejected(raw: string, reason: string): void {
  const result = normalisePhone(raw);
  expect(result.ok, `expected '${raw}' to be rejected`).toBe(false);
  if (!result.ok) expect(result.reason).toBe(reason);
}

describe('normalisePhone — Nigerian formats', () => {
  const variants = [
    '08031234567',
    '0803 123 4567',
    '0803-123-4567',
    '0803.123.4567',
    '(0803) 123 4567',
    '0803 123 4567 ',
    '+2348031234567',
    '+234 803 123 4567',
    '+234-803-123-4567',
    '+234 (0) 803 123 4567',
    '002348031234567',
    '00234 803 123 4567',
    '2348031234567',
    '8031234567',
  ];

  for (const variant of variants) {
    it(`normalises '${variant}'`, () => {
      accepted(variant, '+2348031234567');
    });
  }

  it('handles other mobile prefixes', () => {
    accepted('07012345678', '+2347012345678');
    accepted('09012345678', '+2349012345678');
    accepted('08123456789', '+2348123456789');
  });

  it('accepts an 8-digit Lagos landline', () => {
    accepted('01 234 5678', '+23412345678');
  });

  it('does not misread a national number that happens to start with 234', () => {
    // 10 digits, starts with 2 → not a valid NSN, but must not be treated as
    // country code 234 either (that path requires at least 13 digits).
    rejected('2345678901', 'invalid_nigerian_number');
  });
});

describe('normalisePhone — international formats', () => {
  it('keeps a UK number as international', () => {
    const result = normalisePhone('+44 7911 123456');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.e164).toBe('+447911123456');
      expect(result.region).toBe('international');
    }
  });

  it('keeps a US number as international', () => {
    accepted('+1 (415) 555-2671', '+14155552671');
  });

  it('handles the 00 international prefix', () => {
    accepted('0044 7911 123456', '+447911123456');
  });

  it('still applies Nigerian rules to +234', () => {
    rejected('+2342031234567', 'invalid_nigerian_number');
  });
});

describe('normalisePhone — rejections', () => {
  it('rejects empty input', () => {
    rejected('', 'empty');
    rejected('   ', 'empty');
  });

  it('rejects letters and extensions', () => {
    rejected('not a phone', 'non_numeric_characters');
    rejected('0803 123 4567 ext 12', 'non_numeric_characters');
  });

  it('rejects all zeros', () => {
    rejected('0000000', 'all_zeros');
  });

  it('rejects numbers that are too short', () => {
    rejected('12345', 'too_short');
    rejected('0803123', 'too_short');
    rejected('+234803', 'too_short');
  });

  it('rejects numbers that are too long', () => {
    rejected('+1234567890123456', 'too_long');
    rejected('080312345678901', 'too_long');
  });

  it('rejects a Nigerian number with an impossible leading digit', () => {
    rejected('02031234567', 'invalid_nigerian_number');
  });

  it('rejects an international number starting with zero', () => {
    rejected('+0123456789', 'invalid_international_prefix');
  });
});

describe('isE164', () => {
  it('accepts normalised numbers only', () => {
    expect(isE164('+2348031234567')).toBe(true);
    expect(isE164('+447911123456')).toBe(true);
    expect(isE164('08031234567')).toBe(false);
    expect(isE164('+0123456789')).toBe(false);
    expect(isE164('')).toBe(false);
  });
});
