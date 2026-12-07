# WhatsApp Bulk Outreach (standalone)

Sends WhatsApp messages directly from a CSV. **No pipeline, no database,
no classifier.** Reuses the linked Baileys device. Paced at 1–5 contacts
per minute. Safe to rerun: a ledger prevents double-messaging.

## Prerequisites

- `.env` has `WHATSAPP_PROVIDER=baileys`, `WHATSAPP_AUTH_DIR`, and a
  linked device (`data/whatsapp-auth/`).
- A CSV with these columns:
  - `phone_international` (required, e.g. `+234 703 752 1297`)
  - `clinic_name`, `city`
  - optional `website`, `website_status` (used by `--without-website`)

## Run from the project folder (cmd / Git Bash)

```cmd
cd C:\path\to\auto-reach
npm run whatsapp:outreach -- --csv=data\leads\leads.csv --text-file=data\outreach\message.txt --dry-run
```

The `--` after `whatsapp:outreach` is required for flags to reach the script.

## Flags

| Flag | Description |
|---|---|
| `--csv=<path>` | CSV file **or** a folder holding exactly one `.csv` |
| `--limit=<n>` | Recipients this run (default 50) |
| `--per-minute=<n>` | Pace, 1–5 (default 5) |
| `--to=<+234...>` | Test mode: send one message to this number, then stop |
| `--text="<message>"` | Inline text (single line) |
| `--text-file=<path>` | Read the message from a file (use for multi-line) |
| `--without-website` | Skip clinics that already have a website |
| `--dry-run` | Render recipients and copy, send nothing |

## Message text

Multi-line messages must be written to a file:

```cmd
notepad data\outreach\message.txt
```

Placeholders supported: `{{businessName}}` (clinic name) and `{{city}}`.
Missing values throw an error instead of sending a broken message.

## Typical workflow

```cmd
:: 1. Preview copy and recipients (no sending)
npm run whatsapp:outreach -- --text-file=data\outreach\message.txt --dry-run

:: 2. Test the real send to your own number
npm run whatsapp:outreach -- --text-file=data\outreach\message.txt --to=+2349152300793

:: 3. Run the batch (5/min, ~7 min for 35 clinics)
npm run whatsapp:outreach -- --without-website --limit=50 --text-file=data\outreach\message.txt
```

## Resume & safety

- `data/outreach/sent-ledger.jsonl` records every attempt.
- `sent` and `uncertain` are never retried; only `failed` is retried.
- Rerunning the same command continues where it left off.
- A 500 ms buffer is added on top of the 5/min pace to respect the
  provider token bucket; a `rate_limited` reply is retried once after
  the indicated wait (nothing was transmitted).

## Troubleshooting

- `A message is required` — pass `--text` or `--text-file`.
- `CSV not found` — check the path; a folder must contain exactly one
  `.csv`.
- `--text` looked truncated — use `--text-file` for multi-line.
- Connection failures — verify the device is still linked in
  `data/whatsapp-auth/`.

## Multiple accounts (split the job)

Link additional numbers under their own auth dirs:

```cmd
npm run whatsapp:accounts
npm run whatsapp:link -- --account=acct2
```

`whatsapp:link` refuses to re-link an already-linked account unless you pass
`--fresh`. The outreach script auto-discovers every linked account under
`WHATSAPP_ACCOUNTS_DIR` and shards recipients round-robin across them (each
keeps its own 5/min pace):

```cmd
npm run whatsapp:outreach -- --csv=... --text-file=... --accounts=acct1,acct2
```

Ledger entries record which account sent each message.
