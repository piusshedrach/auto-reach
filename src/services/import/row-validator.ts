import { normaliseName, optionalEmail, optionalText, optionalWebsite } from '../../domain/contact.js';
import { normalisePhone } from '../../domain/phone.js';
import type { ColumnResolution, ImportField } from './columns.js';
import type { CsvRow } from './csv.js';

/**
 * Per-row validation.
 *
 * Every field is checked independently and every problem is reported — a row is
 * not abandoned at the first error. A row with any error produces no business;
 * it produces a report entry (plan §6.1).
 */

export interface FieldError {
  field: string;
  code: string;
  message: string;
}

export interface RowDraft {
  name: string;
  /** E.164. */
  phone: string;
  email: string | null;
  website: string | null;
  location: string | null;
  category: string | null;
}

export type RowValidation =
  | { ok: true; draft: RowDraft; warnings: string[] }
  | {
      ok: false;
      errors: FieldError[];
      warnings: string[];
      name: string | null;
      phone: string | null;
    };

const NAME_MAX = 200;
const LOCATION_MAX = 200;
const CATEGORY_MAX = 100;

export function validateRow(row: CsvRow, resolution: ColumnResolution): RowValidation {
  const warnings: string[] = [];
  const errors: FieldError[] = [];

  if (row.values.length !== row.columnCount) {
    warnings.push(
      `Row has ${row.values.length} cells but the header has ${row.columnCount}; missing cells were treated as empty`,
    );
  }

  const cell = (field: ImportField): string => {
    const binding = resolution.mapping[field];
    if (!binding) return '';
    return row.values[binding.index] ?? '';
  };

  /* name ------------------------------------------------------------------ */
  const name = normaliseName(cell('name'));
  if (name === '') {
    errors.push({ field: 'name', code: 'required', message: 'Business name is empty' });
  } else if (name.length > NAME_MAX) {
    errors.push({
      field: 'name',
      code: 'too_long',
      message: `Business name is longer than ${NAME_MAX} characters`,
    });
  } else if (!/[\p{L}\p{N}]/u.test(name)) {
    errors.push({
      field: 'name',
      code: 'invalid',
      message: 'Business name must contain at least one letter or digit',
    });
  }

  /* phone ----------------------------------------------------------------- */
  const rawPhone = cell('phone');
  const phone = normalisePhone(rawPhone);
  if (!phone.ok) {
    errors.push({ field: 'phone', code: phone.reason, message: phone.detail });
  }

  /* optional fields ------------------------------------------------------- */
  const email = optionalEmail(cell('email'));
  if (!email.ok) errors.push({ field: 'email', code: 'invalid_email', message: email.message });

  const website = optionalWebsite(cell('website'));
  if (!website.ok) errors.push({ field: 'website', code: 'invalid_url', message: website.message });

  const location = optionalText(cell('location'), LOCATION_MAX, 'Location');
  if (!location.ok) errors.push({ field: 'location', code: 'too_long', message: location.message });

  const category = optionalText(cell('category'), CATEGORY_MAX, 'Category');
  if (!category.ok) errors.push({ field: 'category', code: 'too_long', message: category.message });

  if (errors.length > 0) {
    return {
      ok: false,
      errors,
      warnings,
      name: name === '' ? null : name,
      phone: phone.ok ? phone.e164 : rawPhone.trim() || null,
    };
  }

  return {
    ok: true,
    warnings,
    draft: {
      name,
      phone: phone.ok ? phone.e164 : '',
      email: email.ok ? email.value : null,
      website: website.ok ? website.value : null,
      location: location.ok ? location.value : null,
      category: category.ok ? category.value : null,
    },
  };
}
