import { Router } from 'express';
import { z } from 'zod';
import type { BusinessRepository } from '../database/repositories/business.repository.js';
import type { EventRepository } from '../database/repositories/event.repository.js';
import type { NewBusinessRow } from '../database/schema/index.js';
import { normaliseName, optionalEmail, optionalText, optionalWebsite } from '../domain/contact.js';
import { BUSINESS_STATUSES, type BusinessStatus } from '../domain/lifecycle.js';
import { normalisePhone } from '../domain/phone.js';
import { ValidationError } from '../errors.js';
import { validate } from '../middleware/validate.js';

const IdParams = z.object({ id: z.string().min(1) });

const ListQuery = z.object({
  status: z
    .enum(BUSINESS_STATUSES as unknown as [BusinessStatus, ...BusinessStatus[]])
    .optional(),
  category: z.string().min(1).max(100).optional(),
  importId: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

const HistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

/**
 * Only descriptive fields are patchable. `status` is owned by
 * `BusinessLifecycleService`, and `.strict()` makes an attempt to set it a 400
 * rather than a silent no-op.
 */
const PatchBody = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    phone: z.string().trim().min(1).max(40).optional(),
    email: z.string().trim().max(320).nullable().optional(),
    website: z.string().trim().max(500).nullable().optional(),
    location: z.string().trim().max(200).nullable().optional(),
    category: z.string().trim().max(100).nullable().optional(),
  })
  .strict();

export interface BusinessesRouterDependencies {
  businesses: BusinessRepository;
  events: EventRepository;
}

export function createBusinessesRouter(deps: BusinessesRouterDependencies): Router {
  const router = Router();

  router.get('/businesses', validate({ query: ListQuery }), (req, res, next) => {
    try {
      const query = req.validated?.query as z.infer<typeof ListQuery>;

      const data = deps.businesses.list({
        status: query.status,
        category: query.category,
        importId: query.importId,
        limit: query.limit,
        offset: query.offset,
      });

      res.json({
        data,
        pagination: { limit: query.limit, offset: query.offset, count: data.length },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/businesses/:id', validate({ params: IdParams }), (req, res, next) => {
    try {
      const { id } = req.validated?.params as z.infer<typeof IdParams>;
      res.json({ data: deps.businesses.getByIdOrThrow(id) });
    } catch (err) {
      next(err);
    }
  });

  router.patch(
    '/businesses/:id',
    validate({ params: IdParams, body: PatchBody }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const body = req.validated?.body as z.infer<typeof PatchBody>;

        const patch: Partial<Omit<NewBusinessRow, 'id' | 'createdAt'>> = {};

        if (body.name !== undefined) {
          patch.name = normaliseName(body.name);
        }

        if (body.phone !== undefined) {
          const phone = normalisePhone(body.phone);
          if (!phone.ok) {
            throw new ValidationError(`Phone number is invalid: ${phone.detail}`, {
              field: 'phone',
              code: phone.reason,
            });
          }
          patch.phone = phone.e164;
        }

        if (body.email !== undefined) {
          const email = optionalEmail(body.email);
          if (!email.ok) throw new ValidationError(email.message, { field: 'email' });
          patch.email = email.value;
        }

        if (body.website !== undefined) {
          const website = optionalWebsite(body.website);
          if (!website.ok) throw new ValidationError(website.message, { field: 'website' });
          patch.website = website.value;
        }

        if (body.location !== undefined) {
          const location = optionalText(body.location, 200, 'Location');
          if (!location.ok) throw new ValidationError(location.message, { field: 'location' });
          patch.location = location.value;
        }

        if (body.category !== undefined) {
          const category = optionalText(body.category, 100, 'Category');
          if (!category.ok) throw new ValidationError(category.message, { field: 'category' });
          patch.category = category.value;
        }

        if (Object.keys(patch).length === 0) {
          throw new ValidationError('No updatable fields were provided');
        }

        res.json({ data: deps.businesses.update(id, patch) });
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/businesses/:id/history',
    validate({ params: IdParams, query: HistoryQuery }),
    (req, res, next) => {
      try {
        const { id } = req.validated?.params as z.infer<typeof IdParams>;
        const { limit } = req.validated?.query as z.infer<typeof HistoryQuery>;

        deps.businesses.getByIdOrThrow(id);

        res.json({ data: deps.events.listForBusiness(id, limit) });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
