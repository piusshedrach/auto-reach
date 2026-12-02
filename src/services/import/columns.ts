import { ValidationError } from '../../errors.js';

/**
 * Header normalisation and column resolution.
 *
 * Real CSVs from directories and spreadsheets do not agree on column names, so
 * mapping is resolved from an alias table and can be overridden per request
 * (plan §6.1). Nothing is guessed silently: an unresolvable required column is a
 * 400 that lists what was found.
 */

export const IMPORT_FIELDS = ['name', 'phone', 'email', 'website', 'location', 'category'] as const;

export type ImportField = (typeof IMPORT_FIELDS)[number];

export const REQUIRED_IMPORT_FIELDS: readonly ImportField[] = ['name', 'phone'];

/** Ordered by preference: the first alias that exists in the file wins. */
export const FIELD_ALIASES: Record<ImportField, readonly string[]> = {
  name: [
    'name',
    'business_name',
    'businessname',
    'company_name',
    'companyname',
    'company',
    'business',
    'organisation',
    'organization',
    'org',
    'merchant',
    'full_name',
    'title',
  ],
  phone: [
    'phone',
    'phone_number',
    'phonenumber',
    'phone_no',
    'mobile',
    'mobile_number',
    'mobile_no',
    'mobile_phone',
    'whatsapp',
    'whatsapp_number',
    'whatsapp_phone',
    'whatsapp_no',
    'telephone',
    'telephone_number',
    'tel',
    'tel_no',
    'contact',
    'contact_number',
    'contact_no',
    'contact_phone',
    'gsm',
  ],
  email: ['email', 'email_address', 'emailaddress', 'e_mail', 'mail', 'contact_email'],
  website: ['website', 'web_site', 'website_url', 'web_address', 'url', 'site', 'web'],
  location: [
    'location',
    'address',
    'business_address',
    'street_address',
    'city',
    'town',
    'area',
    'region',
    'state',
    'lga',
  ],
  category: [
    'category',
    'industry',
    'niche',
    'sector',
    'business_type',
    'businesstype',
    'trade',
    'service',
    'type',
  ],
};

/** `"Business Name"` → `"business_name"`, `"Phone #"` → `"phone"`. */
export function normaliseHeader(header: string): string {
  return header
    .replace(/^\uFEFF/, '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export interface ColumnBinding {
  field: ImportField;
  /** The header exactly as it appeared in the file. */
  header: string;
  /** Zero-based index into the row array. */
  index: number;
}

export interface ColumnResolution {
  mapping: Partial<Record<ImportField, ColumnBinding>>;
  /** Required fields with no column. */
  missing: ImportField[];
  warnings: string[];
}

/**
 * Resolve canonical fields to columns.
 *
 * `overrides` maps a canonical field to an original header string, e.g.
 * `{ phone: 'WhatsApp No' }`.
 */
export function resolveColumns(
  headers: string[],
  overrides: Partial<Record<ImportField, string>> = {},
): ColumnResolution {
  const normalised = headers.map(normaliseHeader);
  const warnings: string[] = [];

  const firstIndexByHeader = new Map<string, number>();
  normalised.forEach((header, index) => {
    if (header === '') return;
    const first = firstIndexByHeader.get(header);
    if (first !== undefined) {
      warnings.push(
        `Columns ${first + 1} and ${index + 1} both normalise to '${header}'; using column ${first + 1}`,
      );
      return;
    }
    firstIndexByHeader.set(header, index);
  });

  const mapping: Partial<Record<ImportField, ColumnBinding>> = {};

  for (const field of IMPORT_FIELDS) {
    const override = overrides[field];

    if (override !== undefined) {
      const index = normalised.indexOf(normaliseHeader(override));
      if (index === -1) {
        throw new ValidationError(
          `Mapped column '${override}' for '${field}' does not exist in this file`,
          { field, availableHeaders: headers },
        );
      }
      const header = headers[index];
      if (header === undefined) {
        throw new ValidationError(`Column ${index + 1} is missing from the header row`, { field });
      }
      mapping[field] = { field, header, index };
      continue;
    }

    const matched: number[] = [];
    for (const alias of FIELD_ALIASES[field]) {
      const index = normalised.indexOf(alias);
      if (index !== -1 && !matched.includes(index)) matched.push(index);
    }

    const index = matched[0];
    if (index === undefined) continue;

    const header = headers[index];
    if (header === undefined) {
      throw new ValidationError(`Column ${index + 1} is missing from the header row`, { field });
    }

    mapping[field] = { field, header, index };

    if (matched.length > 1) {
      warnings.push(
        `Several columns match '${field}' (${matched
          .map((i) => `'${headers[i]}'`)
          .join(', ')}); using '${headers[index]}'. Override with the 'mapping' field if wrong`,
      );
    }
  }

  const missing = REQUIRED_IMPORT_FIELDS.filter((field) => mapping[field] === undefined);

  return { mapping, missing, warnings };
}

/** Human-readable `{ field: header }` for the import summary. */
export function describeMapping(
  mapping: Partial<Record<ImportField, ColumnBinding>>,
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const field of IMPORT_FIELDS) {
    const binding = mapping[field];
    if (binding) result[field] = binding.header;
  }
  return result;
}
