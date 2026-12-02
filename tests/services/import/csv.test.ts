import { describe, expect, it } from 'vitest';
import { ValidationError } from '../../../src/errors.js';
import { parseCsv } from '../../../src/services/import/csv.js';

describe('parseCsv', () => {
  it('parses a simple file', () => {
    const parsed = parseCsv('Name,Phone\nAcme,08031234567\n');

    expect(parsed.headers).toEqual(['Name', 'Phone']);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]?.values).toEqual(['Acme', '08031234567']);
  });

  it('keeps a comma inside a quoted field', () => {
    const parsed = parseCsv('Name,Phone\n"Acme, Inc",08031234567\n');
    expect(parsed.rows[0]?.values).toEqual(['Acme, Inc', '08031234567']);
  });

  it('keeps a newline inside a quoted field', () => {
    const parsed = parseCsv('Name,Phone,Notes\n"Acme\nDental",08031234567,hi\n');
    expect(parsed.rows[0]?.values[0]).toBe('Acme\nDental');
  });

  it('handles CRLF line endings', () => {
    const parsed = parseCsv('Name,Phone\r\nAcme,08031234567\r\n');
    expect(parsed.headers).toEqual(['Name', 'Phone']);
    expect(parsed.rows[0]?.values).toEqual(['Acme', '08031234567']);
  });

  it('strips a UTF-8 BOM', () => {
    const parsed = parseCsv('\uFEFFName,Phone\nAcme,08031234567\n');
    expect(parsed.headers[0]).toBe('Name');
  });

  it('reports the physical line a record starts on', () => {
    const parsed = parseCsv('Name,Phone\nAcme,1\n\nBeta,2\n');
    expect(parsed.rows.map((row) => row.rowNumber)).toEqual([2, 4]);
  });

  it('keeps ragged rows rather than padding them silently', () => {
    const parsed = parseCsv('Name,Phone,Email\nAcme,08031234567\n');
    expect(parsed.rows[0]?.values).toEqual(['Acme', '08031234567']);
    expect(parsed.rows[0]?.columnCount).toBe(3);
  });

  it('rejects an empty file', () => {
    expect(() => parseCsv('')).toThrow(ValidationError);
  });

  it('rejects a file with only a header row', () => {
    expect(() => parseCsv('Name,Phone\n')).toThrow(ValidationError);
  });

  it('rejects a file whose first line has no headers', () => {
    expect(() => parseCsv(',,\n1,2,3\n')).toThrow(ValidationError);
  });
});
