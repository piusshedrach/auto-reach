import { parse } from 'csv-parse/sync';
import { ValidationError } from '../../errors.js';

/**
 * RFC 4180 parsing via `csv-parse` (quoted fields, embedded commas and
 * newlines, CRLF, BOM). Writing this by hand is a known source of silent
 * corruption, so the parser is a dependency.
 *
 * Row numbers come from the parser's line information, not from array indices,
 * so a report points at the line the operator actually sees in their editor.
 */

export interface CsvRow {
  /** 1-based line in the file where the record starts. */
  rowNumber: number;
  values: string[];
  /** Header count, so ragged rows can be reported rather than silently padded. */
  columnCount: number;
}

export interface ParsedCsv {
  headers: string[];
  rows: CsvRow[];
}

interface CsvRecord {
  record: string[];
  info: { lines: number };
}

/** `info: true` yields `{ record, info }`; older shapes yield a bare array. */
type RawRecord = string[] | CsvRecord;

function toRecord(raw: RawRecord, index: number): CsvRecord {
  if (Array.isArray(raw)) return { record: raw, info: { lines: index + 1 } };
  return raw;
}

export function parseCsv(input: string | Buffer): ParsedCsv {
  let raw: RawRecord[];
  try {
    raw = parse(input, {
      bom: true,
      columns: false,
      skip_empty_lines: true,
      relax_column_count: true,
      info: true,
    }) as RawRecord[];
  } catch (err) {
    throw new ValidationError('The uploaded file could not be parsed as CSV', {
      reason: err instanceof Error ? err.message : String(err),
    });
  }

  const records = raw.map(toRecord);

  const headerRecord = records[0];
  if (headerRecord === undefined) {
    throw new ValidationError('The CSV file is empty');
  }

  const headers = headerRecord.record.map((header) => header.replace(/^\uFEFF/, '').trim());

  if (headers.every((header) => header === '')) {
    throw new ValidationError('The first line of the CSV does not contain column headers');
  }

  if (records.length === 1) {
    throw new ValidationError('The CSV has a header row but no data rows');
  }

  const rows: CsvRow[] = records.slice(1).map(({ record, info }) => ({
    rowNumber: info.lines,
    values: record,
    columnCount: headers.length,
  }));

  return { headers, rows };
}
