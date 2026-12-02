/**
 * Phone normalisation to E.164.
 *
 * The default region is Nigeria (+234) because that is the region the operator
 * imports from. Explicitly international numbers (`+…` or `00…`) are accepted
 * and are not forced through Nigerian rules — a Lagos business may list a UK
 * number.
 *
 * Deliberately strict: a number that cannot be normalised is rejected with a
 * reason, never guessed at and never silently dropped (plan §6.1).
 */

export const DEFAULT_REGION = 'NG' as const;
export const NG_COUNTRY_CODE = '234';

export type PhoneRejection =
  | 'empty'
  | 'non_numeric_characters'
  | 'too_short'
  | 'too_long'
  | 'all_zeros'
  | 'invalid_nigerian_number'
  | 'invalid_international_prefix';

export interface PhoneAccepted {
  ok: true;
  e164: string;
  region: 'NG' | 'international';
}

export interface PhoneRejected {
  ok: false;
  reason: PhoneRejection;
  detail: string;
}

export type PhoneResult = PhoneAccepted | PhoneRejected;

const reject = (reason: PhoneRejection, detail: string): PhoneRejected => ({
  ok: false,
  reason,
  detail,
});

/** E.164: `+`, a non-zero leading digit, 8–15 digits total. */
const E164 = /^\+[1-9]\d{7,14}$/;

export function isE164(value: string): boolean {
  return E164.test(value);
}

/**
 * Nigerian national significant number: 8–10 digits, starting with 1 (landline)
 * or 7/8/9 (mobile). Structure only — we do not validate prefix allocation,
 * because rejecting a real number costs more than accepting an odd one.
 */
function nigerianNumber(nsn: string): PhoneResult {
  if (nsn.length === 0) return reject('empty', 'No digits were supplied');
  if (nsn.length < 8) {
    return reject('too_short', `Nigerian numbers need at least 8 digits after +234; got ${nsn.length}`);
  }
  if (nsn.length > 10) {
    return reject('too_long', `Nigerian numbers need at most 10 digits after +234; got ${nsn.length}`);
  }
  if (!/^[1789]/.test(nsn)) {
    return reject(
      'invalid_nigerian_number',
      `Nigerian numbers must start with 1, 7, 8 or 9 after the country code; got '${nsn[0]}'`,
    );
  }
  return { ok: true, e164: `+${NG_COUNTRY_CODE}${nsn}`, region: 'NG' };
}

function internationalNumber(digits: string): PhoneResult {
  if (digits.length < 8) {
    return reject('too_short', `International numbers need at least 8 digits; got ${digits.length}`);
  }
  if (digits.length > 15) {
    return reject('too_long', `International numbers allow at most 15 digits; got ${digits.length}`);
  }
  if (digits.startsWith('0')) {
    return reject('invalid_international_prefix', 'An international number cannot start with 0');
  }
  if (digits.startsWith(NG_COUNTRY_CODE)) {
    return nigerianNumber(digits.slice(NG_COUNTRY_CODE.length));
  }
  return { ok: true, e164: `+${digits}`, region: 'international' };
}

/**
 * Normalise a raw CSV cell to E.164.
 *
 * Handles: `0803 123 4567`, `0803-123-4567`, `(0803) 123 4567`,
 * `+234 803 123 4567`, `+234 (0) 803 123 4567`, `00234 803 123 4567`,
 * `2348031234567`, `8031234567`.
 */
export function normalisePhone(raw: string): PhoneResult {
  const input = raw.replace(/\u00a0/g, ' ').trim();
  if (input === '') return reject('empty', 'Phone number is empty');

  // `+234 (0) 803…` — the trunk 0 in parentheses is not part of the number.
  const withoutTrunk = input.replace(/\(\s*0\s*\)/g, '');

  const hasPlus = withoutTrunk.startsWith('+');
  const body = hasPlus ? withoutTrunk.slice(1) : withoutTrunk;

  if (!/^[\d\s\-().]+$/.test(body)) {
    return reject(
      'non_numeric_characters',
      'Phone number contains characters other than digits, spaces, +, -, ( and ). ' +
        'Extensions are not supported',
    );
  }

  const digits = body.replace(/\D/g, '');
  if (digits === '') return reject('empty', 'Phone number contains no digits');
  if (/^0+$/.test(digits)) return reject('all_zeros', 'Phone number is all zeros');

  if (hasPlus) return internationalNumber(digits);

  if (digits.startsWith('00')) return internationalNumber(digits.slice(2));

  // `2348031234567` written without a plus. Only treat the leading 234 as a
  // country code when the remaining digits could be a Nigerian number.
  if (digits.startsWith(NG_COUNTRY_CODE) && digits.length >= 13) {
    return nigerianNumber(digits.slice(NG_COUNTRY_CODE.length));
  }

  // Local trunk form: `0803…` → `803…`
  if (digits.startsWith('0')) return nigerianNumber(digits.slice(1));

  // Bare national number: `803…`
  return nigerianNumber(digits);
}
