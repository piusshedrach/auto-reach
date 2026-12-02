/**
 * Direct CSV outreach over the real WhatsApp adapter.
 *
 * This deliberately bypasses the pipeline: no classifier, no task queue, no
 * database, no workers — just the linked device sending to numbers from a CSV.
 * The pipeline's own opt-out, suppression, and lifecycle rules do not run here,
 * so this is for a controlled, one-off batch that the operator has decided on.
 *
 * Sending is paced to a maximum of 5 recipients per minute (configurable
 * lower). Every attempt is appended to a ledger under `DATA_DIR`, so a rerun
 * never messages the same number twice: `sent` and `uncertain` numbers are
 * skipped, and only a `failed` send (WhatsApp definitively delivered nothing)
 * is eligible for a retry.
 *
 *   npm run whatsapp:outreach -- --text="..." --limit=50
 *   npm run whatsapp:outreach -- --text="..." --to=+2349152300793   # one test
 *   npm run whatsapp:outreach -- --text="..." --dry-run
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { env } from '../src/config/env.js';
import { renderTemplate, TemplateError } from '../src/config/outreach.js';
import type { OutgoingMessage, SendMessageResult } from '../src/providers/contracts.js';
import { createBaileysProvider } from '../src/providers/whatsapp/index.js';
import { parseCsv } from '../src/services/import/csv.js';

const DEFAULT_CSV = 'data/leads/nigeria_5star_dental_100_leads.csv';
const DEFAULT_LIMIT = 50;
const MAX_PER_MINUTE = 5;
/** Extra slack so the provider's token bucket has refilled by the next send. */
const GAP_BUFFER_MS = 500;

const USAGE = `
Direct WhatsApp outreach from a CSV (no pipeline, no database).

  npm run whatsapp:outreach -- --text="Good afternoon ..." [options]
  npm run whatsapp:outreach -- --text-file=message.txt [options]

Options:
  --csv=<path>        CSV to read (default ${DEFAULT_CSV})
  --limit=<n>         Recipients to message this run (default ${DEFAULT_LIMIT})
  --per-minute=<n>    Send pace, 1..${MAX_PER_MINUTE} (default ${MAX_PER_MINUTE})
  --to=<+234...>      Test mode: send only to this number, then stop
  --text=<message>    Message body; supports {{businessName}} and {{city}}
  --text-file=<path>  Read the message body from a file
  --without-website   Only clinics with no website of their own
  --dry-run           Render and list recipients; send nothing

Uses WHATSAPP_PROVIDER=baileys and the linked device in WHATSAPP_AUTH_DIR.
Requires a confirmable real connection: this sends visible WhatsApp messages.
`.trim();

interface Lead {
  rowNumber: number;
  name: string;
  city: string;
  phone: string;
  hasOwnWebsite: boolean;
}

interface LedgerEntry {
  phone: string;
  name?: string;
  status: 'sent' | 'failed' | 'uncertain';
  providerMessageId?: string | null;
  at: string;
}

function fail(message: string, code = 1): never {
  console.error(`\n${message}\n`);
  process.exit(code);
}

function parseFlags(args: readonly string[]): Map<string, string> {
  const flags = new Map<string, string>();
  for (const arg of args) {
    const match = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
    if (match?.[1]) flags.set(match[1], match[2] ?? '');
  }
  return flags;
}

/**
 * Restore a multi-line `--text`.
 *
 * `npm run` passes each line of a quoted multi-line argument as its own
 * argument, so `--text="line1\nline2"` arrives as `--text=line1` followed by
 * `line2`. Those trailing arguments contain no `--` and would otherwise be
 * dropped, truncating the message to its first line. `--text-file` remains the
 * documented path for a real message; this only keeps `--text` honest.
 */
function textFromArgs(args: readonly string[]): string | null {
  const index = args.findIndex((arg) => arg.startsWith('--text='));
  if (index === -1) return null;

  const lines = [(args[index] as string).slice('--text='.length)];
  for (const arg of args.slice(index + 1)) {
    if (arg.startsWith('--')) break;
    lines.push(arg);
  }
  return lines.join('\n').trim();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * E.164 digits, or `null`. The CSV's `phone_international` is already
 * international; a leading zero means only the national column was usable and
 * guessing a country code is worse than skipping the row.
 */
function digitsOf(raw: string | undefined): string | null {
  if (!raw) return null;
  const digits = raw.replace(/\D/g, '');
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return digits;
}

function ledgerPath(): string {
  return join(env.DATA_DIR, 'outreach', 'sent-ledger.jsonl');
}

/** Numbers that must not be messaged again: delivered or possibly delivered. */
function loadLedger(): Set<string> {
  const path = ledgerPath();
  const done = new Set<string>();
  if (!existsSync(path)) return done;

  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    if (line.trim() === '') continue;
    try {
      const entry = JSON.parse(line) as LedgerEntry;
      // `uncertain` may already be on the recipient's phone; never resend it.
      if (entry.status === 'sent' || entry.status === 'uncertain') {
        done.add(entry.phone);
      }
    } catch {
      // A torn last line from a killed process is not a send record.
    }
  }
  return done;
}

function recordLedger(entry: LedgerEntry): void {
  const path = ledgerPath();
  mkdirSync(dirname(path), { recursive: true });
  appendFileSync(path, `${JSON.stringify(entry)}\n`);
}

function readLeads(csvPath: string): { leads: Lead[]; skipped: number } {
  const { headers, rows } = parseCsv(readFileSync(csvPath));

  const nameColumn = headers.indexOf('clinic_name');
  const cityColumn = headers.indexOf('city');
  const phoneColumn = headers.indexOf('phone_international');
  const websiteColumn = headers.indexOf('website');
  const websiteStatusColumn = headers.indexOf('website_status');
  if (phoneColumn === -1) {
    fail(`The CSV has no 'phone_international' column (columns: ${headers.join(', ')})`);
  }

  let skipped = 0;
  const leads: Lead[] = [];
  for (const row of rows) {
    const phone = digitsOf(row.values[phoneColumn]);
    if (!phone) {
      skipped += 1;
      continue;
    }
    const website = websiteColumn === -1 ? '' : (row.values[websiteColumn] ?? '').trim();
    const websiteStatus =
      websiteStatusColumn === -1 ? '' : (row.values[websiteStatusColumn] ?? '').trim();

    leads.push({
      rowNumber: row.rowNumber,
      name: nameColumn === -1 ? '' : (row.values[nameColumn] ?? '').trim(),
      city: cityColumn === -1 ? '' : (row.values[cityColumn] ?? '').trim(),
      phone,
      // Two independent signals: the status column, and an actual URL.
      hasOwnWebsite: websiteStatus === 'Own website' || /^https?:\/\//i.test(website),
    });
  }
  return { leads, skipped };
}

/** The `{{businessName}}` / `{{city}}` values for this recipient. */
function variablesFor(lead: Lead): Record<string, string> {
  return {
    businessName: lead.name || 'your business',
    clinicName: lead.name || 'your clinic',
    city: lead.city,
  };
}

async function sendWithRateLimitRetry(
  provider: ReturnType<typeof createBaileysProvider>,
  lead: Lead,
  body: string,
): Promise<SendMessageResult> {
  let result: SendMessageResult | null = null;

  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const id = `outreach:${lead.phone}:${Date.now()}`;
    const message: OutgoingMessage = {
      businessId: 'csv-outreach',
      conversationId: lead.phone,
      phone: `+${lead.phone}`,
      body,
      idempotencyKey: id,
      messageId: id,
      kind: 'outreach',
    };

    result = await provider.sendMessage(message);
    if (result.status !== 'failed' || result.error?.code !== 'rate_limited') {
      return result;
    }

    // The provider's bucket refused before transmitting anything, so waiting
    // and retrying cannot duplicate a message.
    const retryAfter = /retry after (\d+)ms/.exec(result.error.message ?? '');
    await sleep(Number(retryAfter?.[1] ?? 5_000) + GAP_BUFFER_MS);
  }

  return result as SendMessageResult;
}

async function main(): Promise<number> {
  const flags = parseFlags(process.argv.slice(2));

  if (flags.has('help')) {
    console.log(USAGE);
    return 0;
  }

  if (env.WHATSAPP_PROVIDER !== 'baileys') {
    fail(
      'WHATSAPP_PROVIDER is not "baileys", so no real number is linked.\\n' +
        'This script sends real messages; set WHATSAPP_PROVIDER=baileys in .env.',
    );
  }

  const textFile = flags.get('text-file');
  const body = textFile
    ? readFileSync(textFile, 'utf8').trim()
    : (textFromArgs(process.argv.slice(2)) ?? '').trim();

  if (body === '') {
    fail(`A message is required (--text or --text-file).\n\n${USAGE}`, 2);
  }

  const perMinute = Number(flags.get('per-minute') ?? MAX_PER_MINUTE);
  if (!Number.isInteger(perMinute) || perMinute < 1 || perMinute > MAX_PER_MINUTE) {
    fail(`--per-minute must be an integer from 1 to ${MAX_PER_MINUTE}.`, 2);
  }

  const dryRun = flags.has('dry-run');
  const testTo = flags.get('to') ? digitsOf(flags.get('to')) : null;
  if (flags.has('to') && !testTo) {
    fail(`--to is not a valid E.164 number: ${flags.get('to')}`);
  }

  const limitRaw = Number(flags.get('limit') ?? DEFAULT_LIMIT);
  if (!Number.isInteger(limitRaw) || limitRaw < 1) {
    fail('--limit must be a positive integer.', 2);
  }

  // Send to the operator's own linked number is pointless and looks like spam.
  const self = env.WHATSAPP_PAIRING_NUMBER ?? null;

  let targets: Lead[];
  let skipped = 0;
  let alreadySent = 0;
  let duplicates = 0;
  let selfSkipped = 0;
  let hasWebsiteSkipped = 0;
  const withoutWebsite = flags.has('without-website');

  if (testTo) {
    // A test send bypasses the ledger; the point is to prove a send works.
    targets = [
      { rowNumber: 0, name: 'test recipient', city: '', phone: testTo, hasOwnWebsite: false },
    ];
    console.log(`Test mode: one message to +${testTo}.`);
  } else {
    const csvPath = flags.get('csv') ?? DEFAULT_CSV;
    if (!existsSync(csvPath)) fail(`CSV not found: ${csvPath}`);

    const parsed = readLeads(csvPath);
    skipped = parsed.skipped;
    const already = loadLedger();
    const seen = new Set<string>();

    targets = [];
    for (const lead of parsed.leads) {
      if (withoutWebsite && lead.hasOwnWebsite) {
        hasWebsiteSkipped += 1;
        continue;
      }
      if (lead.phone === self) {
        selfSkipped += 1;
        continue;
      }
      if (seen.has(lead.phone)) {
        duplicates += 1;
        continue;
      }
      seen.add(lead.phone);
      if (already.has(lead.phone)) {
        alreadySent += 1;
        continue;
      }
      if (targets.length >= limitRaw) continue;
      targets.push(lead);
    }

    console.log(
      `CSV: ${csvPath}\n` +
        `Recipients: ${targets.length} (limit ${limitRaw}); skipped ` +
        `${skipped} invalid numbers, ${duplicates} duplicates, ` +
        `${alreadySent} already sent, ${selfSkipped} own number` +
        (withoutWebsite ? `, ${hasWebsiteSkipped} with a website` : ''),
    );
  }

  if (targets.length === 0) {
    console.log('\nNothing to send.');
    return 0;
  }

  if (dryRun) {
    const gapMs = Math.ceil(60_000 / perMinute);
    console.log(
      `\nDry run: pace ${perMinute}/min, estimated ` +
        `${Math.ceil(((targets.length - 1) * gapMs) / 1000)}s total.\n`,
    );
    for (const lead of targets) {
      const rendered = renderTemplate({ id: 'cli', body }, variablesFor(lead));
      console.log(`[${lead.rowNumber}] +${lead.phone} ${lead.name}\n${rendered}\n---`);
    }
    return 0;
  }

  const provider = createBaileysProvider(env, {
    logger: {
      info: (fields, message) => console.log(`  · ${message ?? ''}`, fields),
      warn: (fields, message) => console.warn(`  ! ${message ?? ''}`, fields),
      error: (fields, message) => console.error(`  ✗ ${message ?? ''}`, fields),
      debug: () => {
        /* the adapter's debug log is too noisy for a batch run */
      },
    },
  });

  console.log('\nConnecting…');
  await provider.connect();
  try {
    await provider.waitUntilConnected(120_000);
  } catch (error) {
    await provider.close();
    fail(
      `WhatsApp did not connect: ${error instanceof Error ? error.message : String(error)}` +
        '\nNothing was sent. Check the linked device with: npm run whatsapp:status',
    );
  }

  const gapMs = Math.ceil(60_000 / perMinute) + GAP_BUFFER_MS;
  console.log(`Connected. Pacing ${perMinute}/min (${gapMs}ms between sends).\n`);

  let sent = 0;
  let failed = 0;
  let uncertain = 0;
  let templateSkipped = 0;
  const startedAt = Date.now();

  for (let index = 0; index < targets.length; index += 1) {
    const lead = targets[index] as Lead;

    if (index > 0) {
      await sleep(gapMs);
    }

    let rendered: string;
    try {
      rendered = renderTemplate({ id: 'cli', body }, variablesFor(lead));
    } catch (error) {
      templateSkipped += 1;
      console.error(
        `[${index + 1}/${targets.length}] +${lead.phone} skipped: ` +
          (error instanceof TemplateError ? error.message : String(error)),
      );
      continue;
    }

    const result = await sendWithRateLimitRetry(provider, lead, rendered);
    const label = `[${index + 1}/${targets.length}] +${lead.phone}`;

    if (result.status === 'sent') {
      sent += 1;
      console.log(`${label} sent (${result.providerMessageId ?? 'no id'})`);
    } else if (result.status === 'uncertain') {
      uncertain += 1;
      console.warn(
        `${label} UNCERTAIN — not retried; check the phone. ` +
          `${result.error?.code ?? ''} ${result.error?.message ?? ''}`.trim(),
      );
    } else {
      failed += 1;
      console.error(
        `${label} failed: ${result.error?.code ?? 'unknown'} ${result.error?.message ?? ''}`.trim(),
      );
    }

    recordLedger({
      phone: lead.phone,
      name: lead.name,
      status: result.status,
      providerMessageId: result.providerMessageId,
      at: new Date().toISOString(),
    });
  }

  await provider.close();

  const elapsed = Math.round((Date.now() - startedAt) / 1000);
  console.log(
    `\nDone in ${elapsed}s — sent ${sent}, failed ${failed}, uncertain ${uncertain}` +
      (templateSkipped > 0 ? `, skipped ${templateSkipped} (template)` : '') +
      `.\nLedger: ${ledgerPath()}`,
  );

  return failed === 0 && uncertain === 0 && templateSkipped === 0 ? 0 : 1;
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.stack ?? error.message : error);
    process.exit(1);
  });
