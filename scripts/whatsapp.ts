/**
 * Operator CLI for the real WhatsApp adapter.
 *
 * Phase 4 connects WhatsApp *independently of the rest of the application*
 * (plan §8.1): linking a device and sending a controlled test message must work
 * before the workflow is allowed near a real number. Because the pipeline still
 * runs in simulation mode (the classifier, agent, and deployment adapters land in
 * later phases), this CLI is how the adapter is exercised for real.
 *
 *   npm run whatsapp:link                  # link the dedicated number
 *   npm run whatsapp:status                # connection state + one receipt check
 *   npm run whatsapp:send -- --to=+234... --text="test"
 *
 * A real send is irreversible and visible to a human. The CLI never sends
 * without an explicit `--to` and `--text`.
 */

import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const qrTerminal = require('qrcode-terminal') as {
  generate: (input: string, opts?: { small?: boolean }, cb?: (s: string) => void) => void;
};
import { env } from '../src/config/env.js';
import type { OutgoingMessage } from '../src/providers/contracts.js';
import { createBaileysProvider } from '../src/providers/whatsapp/index.js';

const USAGE = `
Auto-Reach WhatsApp CLI

  npm run whatsapp:accounts                       # list linked/free accounts
  npm run whatsapp:link [-- --account=<name>] [-- --fresh] [-- --qr]
  npm run whatsapp:status [-- --account=<name>]
  npm run whatsapp:send -- --to=+2348012345678 --text="Hello" [-- --account=<name>]

Requires WHATSAPP_PROVIDER=baileys. Set WHATSAPP_PAIRING_NUMBER (E.164 digits,
no plus sign) to receive a pairing code instead of a QR payload.

--fresh deletes WHATSAPP_AUTH_DIR first, for credentials left half-written by
an interrupted pairing. It never unlinks a device that is actually paired.
--qr ignores WHATSAPP_PAIRING_NUMBER and links by scanning a QR payload, which
is the more reliable path when the phone rejects a pairing code.
`.trim();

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
 * Throw away credentials from a pairing that never completed.
 *
 * A device that never registered can never be reused, but Baileys still loads
 * whatever `creds.json` it finds. Half-written credentials from a killed or
 * failed attempt therefore fail the *next* run with `401 Connection Failure`
 * before a QR is even requested — which looks like a broken transport and is
 * not. A registered device is left alone.
 */
function discardUnregisteredAuth(dir: string): void {
  const credsPath = join(dir, 'creds.json');
  if (!existsSync(credsPath)) return;

  let registered = false;
  try {
    const parsed = JSON.parse(readFileSync(credsPath, 'utf8')) as { registered?: boolean };
    registered = parsed.registered === true;
  } catch {
    // Unparseable credentials are worthless by definition.
  }
  if (registered) return;

  rmSync(dir, { recursive: true, force: true });
  console.log('Discarded credentials from an interrupted pairing (that device never registered).');
}

const ACCOUNTS_ROOT = env.WHATSAPP_ACCOUNTS_DIR ?? './data/whatsapp-accounts';

/** Read creds.json and report whether an auth dir holds a linked device. */
function accountStatus(dir: string): { linked: boolean; phone: string | null } {
  const credsPath = join(dir, 'creds.json');
  if (!existsSync(credsPath)) return { linked: false, phone: null };
  try {
    const parsed = JSON.parse(readFileSync(credsPath, 'utf8')) as any;
    const meId: string | null = parsed && parsed.me && parsed.me.id ? String(parsed.me.id) : null;
    const phone: string | null = meId ? ((meId as string).split(':')[0] ?? '').split('@')[0] ?? null : null;
    const linked = Boolean(parsed && (parsed.registered || meId));
    return { linked, phone };
  } catch {
    return { linked: false, phone: null };
  }
}

/** All auth dirs known to this installation (accounts root + legacy single dir). */
function discoverAccounts(): { name: string; dir: string }[] {
  const out: { name: string; dir: string }[] = [];
  const seen = new Set<string>();
  if (existsSync(ACCOUNTS_ROOT)) {
    for (const name of readdirSync(ACCOUNTS_ROOT)) {
      const full = join(ACCOUNTS_ROOT, name);
      try {
        if (statSync(full).isDirectory()) {
          out.push({ name, dir: full });
          seen.add(full);
        }
      } catch {
        /* ignore */
      }
    }
  }
  // Legacy single-account dir, if it is not already inside the accounts root.
  const legacy = env.WHATSAPP_AUTH_DIR;
  if (existsSync(legacy) && !seen.has(legacy) && !legacy.startsWith(ACCOUNTS_ROOT)) {
    out.push({ name: 'default (legacy)', dir: legacy });
  }
  return out;
}

function resolveAuthDir(flags: Map<string, string>): string {
  const explicit = flags.get('auth-dir');
  if (explicit) return explicit;
  const account = flags.get('account') ?? flags.get('new');
  if (account) {
    if (account === 'default' && existsSync(env.WHATSAPP_AUTH_DIR) && !env.WHATSAPP_AUTH_DIR.startsWith(ACCOUNTS_ROOT)) {
      return env.WHATSAPP_AUTH_DIR;
    }
    return join(ACCOUNTS_ROOT, account);
  }
  const accounts = discoverAccounts();
  const linked = accounts.filter((a) => accountStatus(a.dir).linked);
  if (accounts.length === 0) {
    // Fall back to the configured single dir.
    return env.WHATSAPP_AUTH_DIR;
  }
  if (linked.length === 1 && accounts.length === 1) {
    return linked[0]!.dir;
  }
  // Ambiguous: caller must choose.
  return '';
}

const [command = 'status', ...rest] = process.argv.slice(2);
const flags = parseFlags(rest);

if (command === 'help' || command === '--help') {
  console.log(USAGE);
  process.exit(0);
}

if (env.WHATSAPP_PROVIDER !== 'baileys') {
  fail(
    'WHATSAPP_PROVIDER is not "baileys", so no real number is configured.\n' +
      'Set WHATSAPP_PROVIDER=baileys in .env (and read docs/design/WHATSAPP_TRANSPORT.md first).',
  );
}

/**
 * Operator-facing logger.
 *
 * The adapter's own logger is structured JSON, which is right for a server and
 * useless on a terminal: "WhatsApp disconnected" arrived with the status code
 * buried in a JSON line. The disconnect code is the only thing that tells an
 * operator what to do, so it is printed as a sentence.
 */
const logger = {
  info: (fields: Record<string, unknown>, message?: string): void => {
    console.log(`  · ${message ?? ''}${detail(fields)}`);
  },
  warn: (fields: Record<string, unknown>, message?: string): void => {
    console.warn(`  ! ${message ?? ''}${detail(fields)}`);
  },
  error: (fields: Record<string, unknown>, message?: string): void => {
    console.error(`  ✗ ${message ?? ''}${detail(fields)}`);
  },
  debug: (): void => {
    /* too noisy for a terminal; the level is for the server */
  },
};

function detail(fields: Record<string, unknown>): string {
  const entries = Object.entries(fields).filter(
    ([key, value]) => value !== null && value !== undefined && key !== 'device',
  );
  if (entries.length === 0) return '';
  return ` (${entries.map(([key, value]) => `${key}: ${String(value)}`).join(', ')})`;
}

const useQr = flags.has('qr');

const resolvedDir = resolveAuthDir(flags);
if (resolvedDir === '') {
  console.log('Multiple accounts found; choose one with --account=<name>:\n');
  for (const a of discoverAccounts()) {
    const s = accountStatus(a.dir);
    console.log(`  ${a.name.padEnd(20)} ${s.linked ? 'LINKED' : 'free/unlinked'}${s.phone ? '  ' + s.phone : ''}  ${a.dir}`);
  }
  process.exit(2);
}
const config = { ...env, WHATSAPP_AUTH_DIR: resolvedDir };

const provider = createBaileysProvider(config as typeof env, {
  logger,
  pairingNumber: useQr ? null : undefined,
  onQr: (qr) => {
    if (!useQr && env.WHATSAPP_PAIRING_NUMBER) {
      console.log('\nWhatsApp answered. Waiting for the pairing code…');
      return;
    }
    console.log('\nScan this QR with WhatsApp > Linked devices > Link a device.');
    console.log('------------------------------------------------------------');
    try {
      qrTerminal.generate(qr, { small: true });
    } catch {
      // Rendering is best-effort; the payload below is the fallback.
    }
    console.log('------------------------------------------------------------');
    console.log('If the QR above does not scan, paste this payload into any QR generator:');
    console.log(`\n${qr}\n`);
  },
  onPairingCode: (code) => {
    console.log('\n============================================================');
    console.log(`   PAIRING CODE (use this one, previous codes are dead): ${code}`);
    console.log('============================================================');
    console.log('On the handset: WhatsApp > Settings > Linked devices > Link a device');
    console.log('> Link with phone number, then type the code above (no spaces).');
    console.log('The code expires in ~60s. Each reconnect prints a NEW code —');
    console.log('only the most recently printed one works.\n');
  },
});

async function listAccounts(): Promise<number> {
  const accounts = discoverAccounts();
  if (accounts.length === 0) {
    console.log('No accounts found.\nCreate one with: npm run whatsapp:link -- --account=acct1');
    return 0;
  }
  console.log('WhatsApp accounts:\n');
  for (const a of accounts) {
    const s = accountStatus(a.dir);
    console.log(
      `  ${a.name.padEnd(22)} ${s.linked ? 'LINKED ' : 'free   '}` +
        `${s.phone ? '  ' + s.phone : ''}\n      ${a.dir}`,
    );
  }
  console.log(
    '\nLink a free/new account: npm run whatsapp:link -- --account=<name>\n' +
      'Re-link (wipe):           npm run whatsapp:link -- --account=<name> --fresh',
  );
  return 0;
}

async function main(): Promise<number> {
  switch (command) {
    case 'accounts':
    case 'list':
      return listAccounts();
    case 'link':
      return link();
    case 'status':
      return status();
    case 'send':
      return send();
    default:
      fail(`Unknown command "${command}".\n\n${USAGE}`, 2);
  }
}

async function link(): Promise<number> {
  const status = accountStatus(resolvedDir);
  if (status.linked && !flags.has('fresh')) {
    console.log(`\nAccount "${flags.get('account') ?? flags.get('new') ?? 'default'}" is already LINKED as ${status.phone ?? 'unknown'}.`);
    console.log('Refusing to re-link. Use --fresh to wipe and re-pair, or pick another --account=<name>.\n');
    process.exit(0);
  }

  if (flags.has('fresh')) {
    rmSync(resolvedDir, { recursive: true, force: true });
    console.log(`Cleared ${resolvedDir}; starting a new pairing.`);
  } else {
    discardUnregisteredAuth(resolvedDir);
  }

  console.log('Connecting… this may take a few seconds.');
  console.log(
    !useQr && env.WHATSAPP_PAIRING_NUMBER
      ? `Pairing code will appear for ${env.WHATSAPP_PAIRING_NUMBER}. Keep this window open.`
      : 'A QR payload will appear. Keep this window open.',
  );

  await provider.connect();
  try {
    await provider.waitUntilConnected(600_000);
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : String(error)}\n`);
    console.error(
      [
        'What the close codes mean:',
        '  401  this number is logged out of the linked-device session; run with --fresh',
        '  403  WhatsApp refused this account (restricted number, or a passkey-only account)',
        '  411  another device holds the session; unlink it first',
        '  428  network drop — the adapter retries on its own; nothing to do',
        '  515  restart required, which is what WhatsApp sends after a successful pairing',
        '',
        'If a pairing code was printed, use the newest one: each reconnect issues a new code.',
        'Retry: npm run whatsapp:link -- --fresh',
      ].join('\n'),
    );
    await provider.close();
    return 1;
  }

  const state = await provider.getConnectionStatus();
  console.log(`\nProvider: ${provider.meta.name}`);
  console.log(`Status:   ${state.status}`);
  console.log(`Auth dir: ${resolvedDir}`);
  console.log('\nCredentials are saved there. Keep listening for replies; Ctrl+C to stop.');

  provider.onMessage(async (message) => {
    console.log(
      `\n[inbound] ${message.fromPhone} at ${message.receivedAt.toISOString()}\n${message.text}\n`,
    );
  });

  // Stay alive: this is the linked device.
  await new Promise<void>((resolve) => {
    const stop = (): void => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });

  await provider.close();
  return 0;
}

async function status(): Promise<number> {
  await provider.connect();
  try {
    await provider.waitUntilConnected(60_000);
  } catch (error) {
    console.log(`Not connected: ${error instanceof Error ? error.message : String(error)}`);
    await provider.close();
    return 1;
  }

  const state = await provider.getConnectionStatus();
  console.log(JSON.stringify({ provider: provider.meta, connection: state }, null, 2));
  await provider.close();
  return 0;
}

async function send(): Promise<number> {
  const to = flags.get('to');
  const text = flags.get('text');
  if (!to || !text) fail('Both --to and --text are required.\n\n' + USAGE, 2);

  await provider.connect();
  await provider.waitUntilConnected(60_000);

  const message: OutgoingMessage = {
    businessId: 'cli',
    conversationId: 'cli',
    phone: to,
    body: text,
    idempotencyKey: `cli:${Date.now()}`,
    messageId: `cli:${Date.now()}`,
    kind: 'outreach',
  };

  const result = await provider.sendMessage(message);
  console.log(JSON.stringify(result, null, 2));

  await provider.close();
  return result.status === 'sent' ? 0 : 1;
}

main()
  .then((code) => {
    process.exit(code);
  })
  .catch(async (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    await provider.close().catch(() => undefined);
    process.exit(1);
  });

