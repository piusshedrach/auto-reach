/**
 * Contact-field normalisation shared by the CSV importer and the business API.
 *
 * Every helper returns a result rather than coercing silently: a value that is
 * present but wrong must be reported, not quietly dropped or truncated.
 */

export type TextResult = { ok: true; value: string | null } | { ok: false; message: string };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*:\/\//i;

export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Display form: trimmed, internal whitespace collapsed. */
export function normaliseName(raw: string): string {
  return collapseWhitespace(raw);
}

/**
 * Comparison form for duplicate detection. Case, punctuation, and spacing are
 * ignored so "Acme Dental Ltd." and "ACME DENTAL LTD" are the same business —
 * but "Acme Dental" and "Acme Dental Clinic" are not.
 */
export function nameKey(name: string): string {
  return normaliseName(name)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Optional free text with a hard length limit. Empty becomes `null`. */
export function optionalText(
  raw: string | null | undefined,
  maxLength: number,
  label: string,
): TextResult {
  const value = collapseWhitespace(raw ?? '');
  if (value === '') return { ok: true, value: null };
  if (value.length > maxLength) {
    return { ok: false, message: `${label} is longer than ${maxLength} characters` };
  }
  return { ok: true, value };
}

export function optionalEmail(raw: string | null | undefined): TextResult {
  const value = collapseWhitespace(raw ?? '');
  if (value === '') return { ok: true, value: null };
  if (value.length > 320) return { ok: false, message: 'Email is longer than 320 characters' };
  if (!EMAIL_PATTERN.test(value)) {
    return { ok: false, message: `'${value}' is not a valid email address` };
  }
  return { ok: true, value };
}

/**
 * Optional website. A bare `acme.com` becomes `https://acme.com/`; anything
 * that still fails to parse as http(s) with a dotted hostname is rejected.
 */
export function optionalWebsite(raw: string | null | undefined): TextResult {
  const value = collapseWhitespace(raw ?? '');
  if (value === '') return { ok: true, value: null };
  if (value.length > 500) return { ok: false, message: 'Website is longer than 500 characters' };

  const candidate = SCHEME_PATTERN.test(value) ? value : `https://${value}`;

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, message: `'${value}' is not a valid URL` };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, message: `Only http and https URLs are supported; got '${url.protocol}'` };
  }
  if (!url.hostname.includes('.')) {
    return { ok: false, message: `'${value}' does not look like a domain name` };
  }

  return { ok: true, value: url.toString() };
}
