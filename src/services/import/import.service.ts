import { nameKey } from '../../domain/contact.js';
import type { BusinessRepository } from '../../database/repositories/business.repository.js';
import type { ImportRepository, ImportStatus } from '../../database/repositories/import.repository.js';
import { ValidationError } from '../../errors.js';
import { ids } from '../../utils/id.js';
import type { WorkspaceService } from '../workspace.service.js';
import {
  describeMapping,
  resolveColumns,
  type ColumnResolution,
  type ImportField,
} from './columns.js';
import { parseCsv, type CsvRow } from './csv.js';
import { validateRow, type FieldError } from './row-validator.js';

/**
 * Import orchestration.
 *
 * Rules this implements (plan §6.1 and the Phase 2 acceptance criteria):
 *   - every row is validated independently and reported, including failures;
 *   - duplicate handling is deterministic (phone + normalised name);
 *   - a shared phone number is a warning, never a silent drop;
 *   - the import record is written before rows are processed, so a crash leaves
 *     a visible `pending` import rather than a partial import nobody can see.
 */

export type RowReport =
  | {
      rowNumber: number;
      status: 'created';
      businessId: string;
      name: string;
      phone: string;
      warnings: string[];
    }
  | {
      rowNumber: number;
      status: 'would_create';
      name: string;
      phone: string;
      warnings: string[];
    }
  | {
      rowNumber: number;
      status: 'duplicate';
      reason: 'duplicate_in_file' | 'duplicate_existing';
      name: string;
      phone: string;
      existingRowNumber?: number;
      existingBusinessId?: string;
      warnings: string[];
    }
  | {
      rowNumber: number;
      status: 'invalid';
      name: string | null;
      phone: string | null;
      errors: FieldError[];
      warnings: string[];
    }
  | {
      rowNumber: number;
      status: 'failed';
      name: string | null;
      phone: string | null;
      error: string;
      warnings: string[];
    };

export interface ImportSummary {
  importId: string | null;
  filename: string;
  dryRun: boolean;
  status: ImportStatus;
  totalRows: number;
  /** Businesses created. In a dry run, businesses that *would* be created. */
  created: number;
  duplicates: number;
  invalid: number;
  failed: number;
  mapping: Record<string, string>;
  warnings: string[];
  rows: RowReport[];
}

export interface RunImportInput {
  filename: string;
  content: Buffer | string;
  /** Canonical field → original header. */
  mapping?: Partial<Record<ImportField, string>>;
  /** Validate and report without writing anything. */
  dryRun?: boolean;
}

export interface ImportServiceDependencies {
  businesses: BusinessRepository;
  imports: ImportRepository;
  workspace: WorkspaceService;
}

export class ImportService {
  constructor(private readonly deps: ImportServiceDependencies) {}

  async run(input: RunImportInput): Promise<ImportSummary> {
    const parsed = parseCsv(input.content);
    const resolution = resolveColumns(parsed.headers, input.mapping ?? {});

    if (resolution.missing.length > 0) {
      throw new ValidationError(
        `Could not find a column for: ${resolution.missing.join(', ')}`,
        {
          missing: resolution.missing,
          headers: parsed.headers,
          resolvedMapping: describeMapping(resolution.mapping),
          hint: 'Send a `mapping` JSON field, e.g. {"phone":"WhatsApp No"}',
        },
      );
    }

    const dryRun = input.dryRun === true;
    const importRecord = dryRun ? null : this.deps.imports.create(input.filename);

    const seenByKey = new Map<string, number>();
    const seenByPhone = new Map<string, number[]>();

    const rows: RowReport[] = [];
    for (const row of parsed.rows) {
      rows.push(
        await this.processRow(row, resolution, {
          filename: input.filename,
          importId: importRecord?.id ?? null,
          dryRun,
          seenByKey,
          seenByPhone,
        }),
      );
    }

    const created = rows.filter(
      (row) => row.status === 'created' || row.status === 'would_create',
    ).length;
    const duplicates = rows.filter((row) => row.status === 'duplicate').length;
    const invalid = rows.filter((row) => row.status === 'invalid').length;
    const failed = rows.filter((row) => row.status === 'failed').length;

    const problems = invalid + failed;
    const status: ImportStatus =
      problems === 0 ? 'completed' : created + duplicates === 0 ? 'failed' : 'completed_with_errors';

    if (importRecord) {
      this.deps.imports.finish(importRecord.id, {
        status,
        totalRows: parsed.rows.length,
        successfulRows: created,
        failedRows: problems,
        errors: rows.filter((row) => row.status === 'invalid' || row.status === 'failed'),
        report: rows,
      });
    }

    return {
      importId: importRecord?.id ?? null,
      filename: input.filename,
      dryRun,
      status,
      totalRows: parsed.rows.length,
      created,
      duplicates,
      invalid,
      failed,
      mapping: describeMapping(resolution.mapping),
      warnings: resolution.warnings,
      rows,
    };
  }

  private async processRow(
    row: CsvRow,
    resolution: ColumnResolution,
    context: {
      filename: string;
      importId: string | null;
      dryRun: boolean;
      seenByKey: Map<string, number>;
      seenByPhone: Map<string, number[]>;
    },
  ): Promise<RowReport> {
    const validation = validateRow(row, resolution);

    if (!validation.ok) {
      return {
        rowNumber: row.rowNumber,
        status: 'invalid',
        name: validation.name,
        phone: validation.phone,
        errors: validation.errors,
        warnings: validation.warnings,
      };
    }

    const { draft } = validation;
    const warnings = [...validation.warnings];

    const key = `${draft.phone}|${nameKey(draft.name)}`;
    const earlierRow = context.seenByKey.get(key);
    if (earlierRow !== undefined) {
      return {
        rowNumber: row.rowNumber,
        status: 'duplicate',
        reason: 'duplicate_in_file',
        name: draft.name,
        phone: draft.phone,
        existingRowNumber: earlierRow,
        warnings,
      };
    }

    const otherRowsWithPhone = context.seenByPhone.get(draft.phone) ?? [];
    if (otherRowsWithPhone.length > 0) {
      warnings.push(
        `Phone ${draft.phone} also appears on row(s) ${otherRowsWithPhone.join(', ')} with a different name; treated as a separate business`,
      );
    }

    const existing = this.deps.businesses.findByPhone(draft.phone);
    const sameBusiness = existing.find((business) => nameKey(business.name) === nameKey(draft.name));

    if (sameBusiness) {
      return {
        rowNumber: row.rowNumber,
        status: 'duplicate',
        reason: 'duplicate_existing',
        name: draft.name,
        phone: draft.phone,
        existingBusinessId: sameBusiness.id,
        warnings,
      };
    }

    if (existing.length > 0) {
      warnings.push(
        `Phone ${draft.phone} is already used by ${existing
          .map((business) => `'${business.name}' (${business.id})`)
          .join(', ')}; imported as a separate business`,
      );
    }

    if (context.dryRun) {
      context.seenByKey.set(key, row.rowNumber);
      context.seenByPhone.set(draft.phone, [...otherRowsWithPhone, row.rowNumber]);
      return {
        rowNumber: row.rowNumber,
        status: 'would_create',
        name: draft.name,
        phone: draft.phone,
        warnings,
      };
    }

    const businessId = ids.business();

    try {
      const workspacePath = await this.deps.workspace.create(businessId);

      this.deps.businesses.createWithEvent(
        {
          id: businessId,
          name: draft.name,
          phone: draft.phone,
          email: draft.email,
          website: draft.website,
          location: draft.location,
          category: draft.category,
          importId: context.importId,
          workspacePath,
        },
        'business.imported',
        {
          importId: context.importId,
          filename: context.filename,
          rowNumber: row.rowNumber,
        },
      );
    } catch (err) {
      // The row is reported, never skipped. An orphaned workspace directory is
      // removed so a failed row leaves nothing behind.
      await this.deps.workspace.remove(businessId).catch(() => undefined);

      return {
        rowNumber: row.rowNumber,
        status: 'failed',
        name: draft.name,
        phone: draft.phone,
        error: err instanceof Error ? err.message : String(err),
        warnings,
      };
    }

    context.seenByKey.set(key, row.rowNumber);
    context.seenByPhone.set(draft.phone, [...otherRowsWithPhone, row.rowNumber]);

    return {
      rowNumber: row.rowNumber,
      status: 'created',
      businessId,
      name: draft.name,
      phone: draft.phone,
      warnings,
    };
  }
}
