import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../src/errors.js';
import {
  describeMapping,
  normaliseHeader,
  resolveColumns,
} from '../../../src/services/import/columns.js';

describe('normaliseHeader', () => {
  it.each([
    ['Business Name', 'business_name'],
    ['  Phone #  ', 'phone'],
    ['WhatsApp No.', 'whatsapp_no'],
    ['E-mail', 'e_mail'],
    ['City/LGA', 'city_lga'],
    ['\uFEFFName', 'name'],
  ])("normalises '%s' to '%s'", (input, expected) => {
    expect(normaliseHeader(input)).toBe(expected);
  });
});

describe('resolveColumns', () => {
  it('maps a realistic header row', () => {
    const { mapping, missing, warnings } = resolveColumns([
      'Business Name',
      'WhatsApp No',
      'Email',
      'City',
      'Industry',
      'Website',
    ]);

    expect(missing).toEqual([]);
    expect(warnings).toEqual([]);
    expect(mapping.name?.header).toBe('Business Name');
    expect(mapping.phone?.header).toBe('WhatsApp No');
    expect(mapping.email?.header).toBe('Email');
    expect(mapping.location?.header).toBe('City');
    expect(mapping.category?.header).toBe('Industry');
    expect(mapping.website?.header).toBe('Website');
  });

  it('accepts alternative names for the same field', () => {
    const { mapping } = resolveColumns(['Company', 'Telephone', 'Address']);
    expect(mapping.name?.header).toBe('Company');
    expect(mapping.phone?.header).toBe('Telephone');
    expect(mapping.location?.header).toBe('Address');
  });

  it('reports missing required columns instead of guessing', () => {
    const { mapping, missing } = resolveColumns(['Company', 'Notes']);
    expect(missing).toEqual(['phone']);
    expect(mapping.name?.header).toBe('Company');
  });

  it('honours an explicit override', () => {
    const { mapping } = resolveColumns(['Business', 'Contact Line'], {
      phone: 'Contact Line',
    });
    expect(mapping.phone?.header).toBe('Contact Line');
    expect(mapping.phone?.index).toBe(1);
  });

  it('rejects an override naming a column that does not exist', () => {
    expect(() => resolveColumns(['Name', 'Phone'], { phone: 'Mobile' })).toThrow(ValidationError);
  });

  it('prefers the earlier alias and warns about the ambiguity', () => {
    const { mapping, warnings } = resolveColumns(['Name', 'Mobile', 'Phone']);
    expect(mapping.phone?.header).toBe('Phone');
    expect(warnings.join(' ')).toContain('Mobile');
    expect(warnings.join(' ')).toContain('Phone');
  });

  it('warns when two columns normalise to the same header', () => {
    const { warnings } = resolveColumns(['Name', 'Phone', 'phone']);
    expect(warnings.join(' ')).toContain('both normalise');
  });

  it('describes the mapping for the summary', () => {
    const { mapping } = resolveColumns(['Business Name', 'Phone']);
    expect(describeMapping(mapping)).toEqual({
      name: 'Business Name',
      phone: 'Phone',
    });
  });
});
