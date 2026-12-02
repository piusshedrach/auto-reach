# Import rules

> The contract the CSV importer guarantees. If a row disappears, this document
> says which rule removed it and why.

**Source of truth:** `src/services/import/`, `src/domain/phone.ts`,
`src/domain/contact.ts`.

---

## Endpoint

```
POST /api/imports            multipart/form-data
  file     required          .csv or .txt, ≤ 10 MB
  mapping  optional          JSON object: { "<field>": "<original header>" }
  dryRun   optional          "true" → validate and report, write nothing
```

Canonical fields: `name`, `phone`, `email`, `website`, `location`, `category`.
`name` and `phone` are required.

```
GET /api/imports              newest first
GET /api/imports/:id          the stored record, including the full row report
```

A successful parse returns `201` even when every row failed — an import record
*was* created. The summary says what happened to each row.

---

## Column detection

Headers are normalised (`"Business Name"` → `business_name`, `"Phone #"` →
`phone`) and matched against an alias table. The first alias that exists in the
file wins, so `Phone` beats `Mobile` if both are present — and the response
includes a warning naming both, because that is a coin flip the operator should
know about.

If `name` or `phone` cannot be resolved, the request fails with `400` and
`details.headers` / `details.missing`. **The importer never guesses** which
column is the phone number.

Override detection per request:

```json
{ "phone": "Contact Line", "name": "Company" }
```

Values are the headers **as they appear in the file**.

---

## Phone normalisation

Default region is **Nigeria (+234)**. Accepted local forms:

| Input | Result |
|---|---|
| `08031234567` | `+2348031234567` |
| `0803 123 4567` | `+2348031234567` |
| `0803-123-4567` | `+2348031234567` |
| `(0803) 123 4567` | `+2348031234567` |
| `+234 803 123 4567` | `+2348031234567` |
| `+234 (0) 803 123 4567` | `+2348031234567` |
| `00234 803 123 4567` | `+2348031234567` |
| `2348031234567` | `+2348031234567` |
| `8031234567` | `+2348031234567` |
| `01 234 5678` | `+23412345678` |

A Nigerian number needs 8–10 digits after `+234` and must start with 1
(landline) or 7/8/9 (mobile). Prefix *allocation* is not validated — rejecting a
real number costs more than accepting an odd one.

Explicitly international numbers (`+…`, `00…`) are kept as international after
an E.164 length check (8–15 digits). A Lagos business may legitimately list a UK
number.

Rejection reasons, all reported per row:

| Code | Cause |
|---|---|
| `empty` | Nothing, or only punctuation |
| `non_numeric_characters` | Letters, or an extension |
| `too_short` / `too_long` | Outside the allowed digit counts |
| `all_zeros` | `0000000` |
| `invalid_nigerian_number` | Bad leading digit after `+234` |
| `invalid_international_prefix` | An international number starting with 0 |

---

## Duplicate rules

Identity is **E.164 phone + normalised name**. Name normalisation lowercases,
replaces punctuation with spaces, and collapses whitespace — so
`"ACME  DENTAL LTD."` and `"Acme Dental Ltd"` are the same business, while
`"Acme Dental"` and `"Acme Dental Clinic"` are not.

| Situation | Outcome |
|---|---|
| Same phone **and** same name already in the database | `duplicate` / `duplicate_existing` — not created, `existingBusinessId` returned |
| Same phone **and** same name earlier in this file | `duplicate` / `duplicate_in_file` — not created, `existingRowNumber` returned |
| Same phone, **different** name | **created**, with a warning naming the other business |
| Re-importing the same file | every row `duplicate_existing`; nothing new is created |

The third row is deliberate. The plan forbids silently discarding distinct
businesses that share a number, so a shared number is a warning, never a skip.

---

## Row outcomes

| Status | Meaning |
|---|---|
| `created` | Business inserted, workspace created, `business.imported` event written |
| `would_create` | Dry run only — nothing written |
| `duplicate` | Skipped per the rules above; nothing written |
| `invalid` | Failed validation; every problem listed in `errors[]` |
| `failed` | Passed validation but persistence threw; `error` explains why |

`totalRows = created + duplicates + invalid + failed`, always. Nothing is
unaccounted for.

Validation collects **all** errors on a row, not just the first, so one pass over
the report is enough to fix the file.

---

## Persistence

- The `imports` row is written **before** the first business, with status
  `pending`. A crash leaves a visible pending import, not a silent partial one.
- Each business and its `business.imported` event commit in one transaction.
- The workspace is created before the insert. If the insert fails, the directory
  is removed, so a failed row leaves nothing behind.
- The full row report is stored in `imports.report`; failures are also in
  `imports.errors`.

Import status: `completed` (no failures), `completed_with_errors` (some rows
succeeded, some failed), `failed` (nothing succeeded).

---

## Known limits

- **Import runs inside the request.** The 10 MB cap bounds it, but a file with
  tens of thousands of rows will hold the connection open. Move it to the queue
  when that becomes real.
- **Concurrent imports of the same file can race.** `businesses.phone` is not
  unique (by design), so two simultaneous imports can both create a business.
  Serialise imports, or add a unique index on a stored name key, before running
  imports in parallel.
- **A crash mid-import is not resumable.** Re-upload the file: the duplicate
  rules make that safe.
