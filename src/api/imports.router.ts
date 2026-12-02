import { Router, type RequestHandler } from 'express';
import multer from 'multer';
import type { ImportRepository } from '../database/repositories/import.repository.js';
import { AppError, ValidationError } from '../errors.js';
import { IMPORT_FIELDS, type ImportField } from '../services/import/columns.js';
import type { ImportService } from '../services/import/import.service.js';

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const CSV_EXTENSION = /\.(csv|txt)$/i;
const CSV_MIMETYPES = new Set([
  'text/csv',
  'application/csv',
  'text/plain',
  'application/vnd.ms-excel',
]);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
});

/** Multer errors are not `AppError`s; translate them so clients get a real status. */
const uploadCsv: RequestHandler = (req, res, next) => {
  upload.single('file')(req, res, (err: unknown) => {
    if (err === undefined || err === null) {
      next();
      return;
    }

    if (err instanceof multer.MulterError) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE';
      next(
        new AppError(
          tooLarge ? 413 : 400,
          'upload_rejected',
          tooLarge ? `CSV is larger than ${MAX_UPLOAD_BYTES} bytes` : err.message,
          { code: err.code },
        ),
      );
      return;
    }

    next(err);
  });
};

function assertCsvFile(file: Express.Multer.File): void {
  if (file.size === 0) {
    throw new ValidationError('The uploaded file is empty');
  }

  const extensionOk = CSV_EXTENSION.test(file.originalname);
  const mimetypeOk = CSV_MIMETYPES.has(file.mimetype.toLowerCase());

  if (!extensionOk && !mimetypeOk) {
    throw new AppError(415, 'unsupported_file_type', 'Upload a .csv file', {
      filename: file.originalname,
      mimetype: file.mimetype,
    });
  }
}

/**
 * `mapping` arrives as a JSON string in a multipart field:
 * `{"phone":"WhatsApp No","name":"Company"}`.
 */
function parseMappingField(raw: unknown): Partial<Record<ImportField, string>> | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;

  if (typeof raw !== 'string') {
    throw new ValidationError("The 'mapping' field must be a JSON object encoded as a string");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ValidationError("The 'mapping' field is not valid JSON", { received: raw });
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError("The 'mapping' field must be a JSON object");
  }

  const allowed = new Set<string>(IMPORT_FIELDS);
  const mapping: Partial<Record<ImportField, string>> = {};

  for (const [field, header] of Object.entries(parsed)) {
    if (!allowed.has(field)) {
      throw new ValidationError(`Unknown mapping field '${field}'`, { allowed: [...allowed] });
    }
    if (typeof header !== 'string' || header.trim() === '') {
      throw new ValidationError(`Mapping for '${field}' must be a non-empty column name`);
    }
    mapping[field as ImportField] = header;
  }

  return mapping;
}

function isTruthy(value: unknown): boolean {
  return value === true || value === 'true' || value === '1';
}

export interface ImportsRouterDependencies {
  service: ImportService;
  imports: ImportRepository;
}

export function createImportsRouter(deps: ImportsRouterDependencies): Router {
  const router = Router();

  /**
   * `POST /api/imports` — multipart, field name `file`.
   *
   * Optional: `mapping` (JSON string) to override column detection, and
   * `dryRun=true` (field or query) to validate and preview without writing.
   */
  router.post('/imports', uploadCsv, async (req, res, next) => {
    try {
      const file = req.file;
      if (!file) {
        throw new ValidationError("Attach the CSV as a multipart field named 'file'");
      }

      assertCsvFile(file);

      const body = (req.body ?? {}) as Record<string, unknown>;
      const mapping = parseMappingField(body.mapping);
      const dryRun = isTruthy(req.query.dryRun) || isTruthy(body.dryRun);

      const summary = await deps.service.run({
        filename: file.originalname,
        content: file.buffer,
        mapping,
        dryRun,
      });

      if (summary.importId) {
        res.location(`/api/imports/${summary.importId}`);
      }

      res.status(201).json(summary);
    } catch (err) {
      next(err);
    }
  });

  router.get('/imports', (req, res, next) => {
    try {
      const limit = Math.min(Math.max(Number(req.query.limit ?? 50) || 50, 1), 200);
      const offset = Math.max(Number(req.query.offset ?? 0) || 0, 0);
      const data = deps.imports.list(limit, offset);

      res.json({ data, pagination: { limit, offset, count: data.length } });
    } catch (err) {
      next(err);
    }
  });

  router.get('/imports/:id', (req, res, next) => {
    try {
      res.json({ data: deps.imports.getByIdOrThrow(req.params.id) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
