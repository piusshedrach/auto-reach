/**
 * Baileys WhatsApp adapter (plan Phase 4).
 *
 * Baileys links this application to a WhatsApp account as a *device*, over a
 * WebSocket. It is not an official client: WhatsApp's terms forbid it, and the
 * number can be restricted or banned. That risk is accepted by the operator and
 * recorded in `docs/design/WHATSAPP_TRANSPORT.md`; it is not mitigated by code.
 *
 * What the code does own is honesty about outcomes:
 *
 *   - `sent` only when WhatsApp returned a message id,
 *   - `failed` only when the provider definitively refused (no delivery),
 *   - `uncertain` for everything else, so `MessageDispatchService` reconciles
 *     instead of blindly re-sending a message that may already be on someone's
 *     phone. A duplicate outreach is not a harmless retry; it is the pattern
 *     that gets a number banned.
 *
 * Library-specific types stop at this file. Tests inject a `createSocket` double,
 * so the whole adapter is exercised without the Baileys library or a phone.
 */

import { randomUUID } from 'node:crypto';
import { pino } from 'pino';
import type {
  ConnectionStatus,
  IncomingHandler,
  MessagingProvider,
  OutgoingMessage,
  ProviderMeta,
  SendMessageResult,
  SendStatus,
} from '../contracts.js';
import { normalizeInbound, toJid, type RawInbound } from './normalize.js';
import { SendRateLimiter } from './rate-limit.js';

/** Receipt statuses at or above this mean WhatsApp accepted the message. */
const SERVER_ACK = 2;

/** Status code WhatsApp uses for a logged-out linked device. */
const LOGGED_OUT = 401;

/**
 * Closes that are worth another socket.
 *
 * 428 `connectionClosed` and 408 `connectionLost` are ordinary network drops;
 * 515 `restartRequired` is what WhatsApp sends *after* a successful pairing and
 * a QR refresh; 500 `badSession` and 503 `unavailableService` recover on retry.
 * 401 needs a new pairing, and 403/411/440 mean the operator must act.
 */
const RETRYABLE_CLOSE_CODES = new Set([408, 428, 500, 503, 515]);

const PROVIDER_NAME = 'baileys-whatsapp';

export interface WhatsAppLogger {
  info(obj: Record<string, unknown>, msg?: string): void;
  warn(obj: Record<string, unknown>, msg?: string): void;
  error(obj: Record<string, unknown>, msg?: string): void;
  debug(obj: Record<string, unknown>, msg?: string): void;
}

/** The narrow slice of a Baileys socket this adapter uses. */
export interface BaileysSocket {
  ev: { on(event: string, handler: (arg: unknown) => void): void };
  sendText(
    jid: string,
    text: string,
  ): Promise<{ key?: { id?: string | null } | null } | null | undefined>;
  requestPairingCode(phoneNumber: string): Promise<string>;
  end(error?: Error): void;
  user?: { id?: string | null } | null;
}

export interface SocketBundle {
  socket: BaileysSocket;
}

export interface BaileysProviderOptions {
  /** Directory holding the linked-device credentials. */
  authDir: string;
  /** E.164 digits. When set and the device is not registered, a pairing code is requested. */
  pairingNumber?: string | null;
  /** Reported to WhatsApp as the linked device's name. */
  deviceName?: string;
  sendsPerMinute?: number;
  /** Gap after a *successful* send to the same number. */
  recipientCooldownMs?: number;
  sendTimeoutMs?: number;
  /** Base delay for reconnects; doubled per attempt. */
  reconnectDelayMs?: number;
  /** Consecutive reconnect attempts before the adapter stops trying. */
  maxReconnectAttempts?: number;
  /** Milliseconds. Injected for deterministic tests. */
  clock?: () => number;
  logger?: WhatsAppLogger;
  /** A QR payload to display. The adapter never renders one itself. */
  onQr?: (qr: string) => void;
  onPairingCode?: (code: string) => void;
  /** Test seam. Defaults to the real Baileys socket. */
  createSocket?: () => Promise<SocketBundle>;
}

interface ConnectionUpdate {
  connection?: 'connecting' | 'open' | 'close';
  qr?: string;
  lastDisconnect?: {
    error?: { output?: { statusCode?: number }; message?: string };
  };
}

interface UpsertPayload {
  type?: string;
  messages?: RawInbound[];
}

interface MessageUpdate {
  key?: { id?: string | null };
  update?: { status?: number | null };
}

interface ErrorWithStatus {
  output?: { statusCode?: number };
  statusCode?: number;
  message?: string;
}

class SendTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`WhatsApp send did not resolve within ${timeoutMs}ms`);
    this.name = 'SendTimeoutError';
  }
}

function statusCodeOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  const candidate = error as ErrorWithStatus;
  const code = candidate.output?.statusCode ?? candidate.statusCode;
  return typeof code === 'number' ? code : null;
}

function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error !== null) {
    const candidate = error as ErrorWithStatus;
    if (typeof candidate.message === 'string') return candidate.message;
  }
  return String(error);
}

/**
 * Did WhatsApp definitely refuse the message?
 *
 * Only client-error statuses count. Network and server errors (408, 428, 500,
 * 503, socket resets) are ambiguous by definition: the stanza may have arrived.
 */
function isDefiniteRejection(error: unknown): boolean {
  const code = statusCodeOf(error);
  if (code === null) return false;
  return [400, 401, 403, 404, 405, 406, 409, 410].includes(code);
}

export class BaileysWhatsAppProvider implements MessagingProvider {
  readonly meta: ProviderMeta = {
    name: PROVIDER_NAME,
    mode: 'production',
    simulated: false,
  };

  private readonly now: () => number;
  private readonly sendTimeoutMs: number;
  private readonly limiter: SendRateLimiter;
  private readonly outcomes = new Map<string, SendMessageResult>();

  private socket: BaileysSocket | null = null;
  private connected = false;
  private handler: IncomingHandler | null = null;
  private waiters: Array<() => void> = [];

  /** Held so a closed socket can be replaced with an identical one. */
  private openFactory: (() => Promise<SocketBundle>) | null = null;
  /**
   * Credentials are persisted with `void saveCreds()`. A reconnect that starts
   * before that write lands reloads stale `registered: false` credentials and
   * re-requests a pairing code, which is the loop the operator saw. This promise
   * is awaited before every reconnect so the disk is authoritative.
   */
  private pendingCredsSave: Promise<void> | null = null;
  /** Set by `close()`; stops every pending and future reconnect. */
  private closedByUs = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  /** Surfaced in the DNS-free `waitUntilConnected` timeout so the CLI can say why. */
  private lastCloseReason: string | null = null;

  constructor(private readonly options: BaileysProviderOptions) {
    this.now = options.clock ?? Date.now;
    this.sendTimeoutMs = options.sendTimeoutMs ?? 30_000;
    this.limiter = new SendRateLimiter({
      sendsPerMinute: options.sendsPerMinute ?? 10,
      recipientCooldownMs: options.recipientCooldownMs ?? 60_000,
      now: this.now,
    });
  }

  /* ------------------------------ lifecycle ----------------------------- */

  async connect(): Promise<void> {
    if (this.socket) return;

    this.closedByUs = false;
    this.openFactory = this.options.createSocket ?? (() => this.createBaileysSocket());
    await this.openSocket();
  }

  private async openSocket(): Promise<void> {
    const bundle = await this.openFactory!();
    this.socket = bundle.socket;
    this.attach(bundle.socket);
  }

  /** Resolves once WhatsApp reports the device connected. */
  async waitUntilConnected(timeoutMs: number): Promise<void> {
    if (this.connected) return;

    await new Promise<void>((resolve, reject) => {
      const remove = (): void => {
        this.waiters = this.waiters.filter((w) => w !== onConnected);
      };
      const onConnected = (): void => {
        clearTimeout(timer);
        remove();
        resolve();
      };
      const timer = setTimeout(() => {
        remove();
        reject(
          new Error(
            `WhatsApp did not connect within ${timeoutMs}ms` +
              (this.lastCloseReason ? ` (last close: ${this.lastCloseReason})` : ''),
          ),
        );
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push(onConnected);
    });
  }

  async close(): Promise<void> {
    this.closedByUs = true;
    this.clearReconnect();
    this.socket?.end(undefined);
    this.socket = null;
    this.connected = false;
    this.waiters = [];
    this.pendingCredsSave = null;
  }

  async getConnectionStatus(): Promise<ConnectionStatus> {
    return {
      provider: this.meta.name,
      status: this.connected ? 'connected' : 'disconnected',
    };
  }

  onMessage(handler: IncomingHandler): void {
    this.handler = handler;
  }

  /* -------------------------------- send -------------------------------- */

  async sendMessage(input: OutgoingMessage): Promise<SendMessageResult> {
    const jid = toJid(input.phone);
    if (!jid) {
      return this.failure(
        'invalid_recipient',
        `'${input.phone}' is not a valid E.164 number`,
      );
    }

    const recipient = jid.slice(0, -'@s.whatsapp.net'.length);
    const decision = this.limiter.check(recipient);
    if (!decision.allowed) {
      return this.failure(
        'rate_limited',
        `Send blocked by ${decision.reason}; retry after ${decision.retryAfterMs}ms`,
      );
    }

    if (!this.socket || !this.connected) {
      // Nothing was transmitted, so this is a failure, not an uncertainty.
      return this.failure('not_connected', 'WhatsApp is not connected');
    }

    // Correlation id for a send whose outcome may not be known in time.
    const localId = `wa_${randomUUID()}`;
    this.outcomes.set(localId, this.result('uncertain', localId, null));

    const pending = this.socket.sendText(jid, input.body);

    try {
      const sent = await withTimeout(pending, this.sendTimeoutMs);
      const providerMessageId = sent?.key?.id ?? null;
      if (!providerMessageId) {
        // Resolved without an id: WhatsApp accepted the call but proved nothing.
        return this.outcomes.get(localId) ?? this.result('uncertain', localId, null);
      }
      return this.markSent(localId, providerMessageId, recipient);
    } catch (error) {
      if (error instanceof SendTimeoutError) {
        this.log('warn', 'send timed out; outcome is uncertain', {
          businessId: input.businessId,
          messageId: input.messageId,
          localId,
        });
        // The promise may still resolve: record the real id whenever it does, so
        // reconciliation can find it instead of leaving the message unknown.
        void pending
          .then((sent) => {
            const providerMessageId = sent?.key?.id ?? null;
            if (providerMessageId) this.markSent(localId, providerMessageId, recipient);
          })
          .catch((lateError: unknown) => {
            this.log('warn', 'late send failure after timeout; keeping uncertain', {
              localId,
              error: messageOf(lateError),
            });
          });
        return this.result('uncertain', localId, null, {
          code: 'timeout',
          message: `WhatsApp did not acknowledge within ${this.sendTimeoutMs}ms`,
        });
      }

      if (isDefiniteRejection(error)) {
        // WhatsApp refused it: no message was delivered, so a retry is safe.
        const failed = this.failure('recipient_rejected', messageOf(error), localId);
        this.outcomes.set(localId, failed);
        return failed;
      }

      this.log('warn', 'send error with unknown outcome', {
        businessId: input.businessId,
        messageId: input.messageId,
        localId,
        error: messageOf(error),
      });
      return this.result('uncertain', localId, null, {
        code: 'send_error',
        message: messageOf(error),
      });
    }
  }

  /**
   * A local lookup, not a server one.
   *
   * WhatsApp offers no "did you deliver this?" API. The adapter remembers what
   * happened to sends it initiated and what delivery receipts reported, and
   * returns `null` for anything it has no record of — reconciliation then
   * retries later rather than guessing. Entries are in-memory: after a restart
   * an uncertain message stays unresolved, which is the safe direction.
   */
  async queryMessage(providerMessageId: string): Promise<SendMessageResult | null> {
    return this.outcomes.get(providerMessageId) ?? null;
  }

  /* ------------------------------ internals ----------------------------- */

  private markSent(localId: string, providerMessageId: string, recipient: string): SendMessageResult {
    const sent = this.result('sent', providerMessageId, new Date(this.now()));
    // Both ids resolve: the caller may query with either.
    this.outcomes.set(localId, sent);
    this.outcomes.set(providerMessageId, sent);
    this.limiter.recordSuccess(recipient);
    return sent;
  }

  private attach(socket: BaileysSocket): void {
    socket.ev.on('connection.update', (raw) => this.onConnectionUpdate(raw));
    socket.ev.on('messages.upsert', (raw) => {
      void this.onUpsert(raw);
    });
    socket.ev.on('messages.update', (raw) => this.onMessagesUpdate(raw));
  }

  private onConnectionUpdate(raw: unknown): void {
    const update = (raw ?? {}) as ConnectionUpdate;

    if (update.qr) this.options.onQr?.(update.qr);

    if (update.connection === 'open') {
      this.connected = true;
      this.reconnectAttempts = 0;
      this.lastCloseReason = null;
      this.log('info', 'WhatsApp connected', { device: this.options.deviceName ?? null });
      const waiters = this.waiters;
      this.waiters = [];
      for (const waiter of waiters) waiter();
      return;
    }

    if (update.connection === 'close') {
      this.connected = false;
      const code = update.lastDisconnect?.error?.output?.statusCode ?? null;
      const reason = update.lastDisconnect?.error?.message ?? null;
      const loggedOut = code === LOGGED_OUT;
      this.lastCloseReason = `${code ?? 'unknown'}${reason ? `: ${reason}` : ''}`;
      this.log(loggedOut ? 'error' : 'warn', 'WhatsApp disconnected', {
        statusCode: code,
        reason,
        action: loggedOut ? 're-pair the device' : 'reconnect',
      });
      // Baileys never reconnects by itself. Without this, a 428 or 515 close
      // leaves the process waiting for a QR that is never sent again.
      if (!loggedOut) this.scheduleReconnect(code);
    }
  }

  /**
   * Replace a closed socket. A pairing or QR refresh is only possible on a live
   * connection, so this is what makes `npm run whatsapp:link` survive the first
   * 428 that WhatsApp sends to an unlinked device.
   */
  private scheduleReconnect(code: number | null): void {
    if (this.closedByUs || !this.openFactory) return;
    if (this.reconnectTimer) return;

    if (!RETRYABLE_CLOSE_CODES.has(code ?? 428)) {
      this.log('error', 'not reconnecting; this close needs operator action', {
        statusCode: code,
      });
      return;
    }

    const max = this.options.maxReconnectAttempts ?? 5;
    if (this.reconnectAttempts >= max) {
      this.log('error', 'giving up after repeated disconnects', {
        attempts: this.reconnectAttempts,
        statusCode: code,
      });
      return;
    }

    const delay = (this.options.reconnectDelayMs ?? 2_000) * 2 ** this.reconnectAttempts;
    this.reconnectAttempts += 1;
    this.log('info', 'reconnecting', { attempt: this.reconnectAttempts, delayMs: delay });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.reconnect();
    }, delay);
  }

  private async reconnect(): Promise<void> {
    if (this.closedByUs) return;

    // Never reopen before the last credential write has landed, otherwise the
    // new socket reads stale `registered: false` and re-requests a pairing code.
    if (this.pendingCredsSave) {
      this.log('info', 'waiting for credentials to be saved before reconnecting', {});
      await this.pendingCredsSave;
    }

    const previous = this.socket;
    this.socket = null;
    try {
      previous?.end(undefined);
    } catch {
      // Already gone; the close event is what told us.
    }

    try {
      await this.openSocket();
    } catch (error) {
      this.log('error', 'reconnect failed', { error: messageOf(error) });
      this.scheduleReconnect(428);
    }
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private async onUpsert(raw: unknown): Promise<void> {
    const payload = (raw ?? {}) as UpsertPayload;
    // `append`/`notify` carry history during sync; only live messages are replies.
    if (payload.type && payload.type !== 'notify') return;

    for (const entry of payload.messages ?? []) {
      const outcome = normalizeInbound({
        provider: this.meta.name,
        raw: entry,
        now: this.now,
      });

      if (!outcome.ok) {
        this.log('debug', 'inbound ignored', { reason: outcome.reason });
        continue;
      }

      if (!this.handler) {
        this.log('warn', 'inbound message with no handler', {
          providerMessageId: outcome.message.providerMessageId,
        });
        continue;
      }

      try {
        await this.handler(outcome.message);
      } catch (error) {
        // A persistence failure must not kill the socket; the log is the record.
        this.log('error', 'inbound handler failed', {
          providerMessageId: outcome.message.providerMessageId,
          error: messageOf(error),
        });
      }
    }
  }

  private onMessagesUpdate(raw: unknown): void {
    const updates = Array.isArray(raw) ? raw : [raw as MessageUpdate];

    for (const entry of updates as MessageUpdate[]) {
      const id = entry.key?.id;
      const status = entry.update?.status;
      if (typeof id !== 'string' || typeof status !== 'number') continue;
      if (status < SERVER_ACK) continue;

      const existing = this.outcomes.get(id);
      if (existing?.status === 'sent') continue;

      const sentAt = existing?.sentAt ?? new Date(this.now());
      this.outcomes.set(id, this.result('sent', id, sentAt));
    }
  }

  private result(
    status: SendStatus,
    providerMessageId: string | null,
    sentAt: Date | null,
    error?: { code: string; message: string },
  ): SendMessageResult {
    const base: SendMessageResult = {
      provider: this.meta.name,
      providerMessageId,
      status,
      simulated: false,
      sentAt: status === 'sent' ? sentAt : null,
    };
    return error ? { ...base, error } : base;
  }

  private failure(
    code: string,
    message: string,
    providerMessageId: string | null = null,
  ): SendMessageResult {
    return this.result('failed', providerMessageId, null, { code, message });
  }

  private log(
    level: 'info' | 'warn' | 'error' | 'debug',
    message: string,
    fields: Record<string, unknown>,
  ): void {
    this.options.logger?.[level](fields, message);
  }

  /** Real Baileys socket. Imported lazily so tests never load the library. */
  private async createBaileysSocket(): Promise<SocketBundle> {
    const module = (await import('@whiskeysockets/baileys')) as unknown as BaileysModule;
    const auth = await module.useMultiFileAuthState(this.options.authDir);
    const creds = (auth.state as { creds?: { registered?: boolean; me?: { id?: string | null } | null } }).creds;
    // A device that has a `me.id` is already linked, even if the `registered`
    // flag never got persisted (e.g. the link process was closed before the
    // final creds write). Treating such a device as unregistered makes Baileys
    // request a pairing code for an already-linked account, which WhatsApp
    // rejects with 405/401.
    const registered = Boolean(creds?.registered || creds?.me?.id);

    // WhatsApp rejects connections made with an outdated protocol version
    // (Baileys' bundled default) with a 405 "Connection Failure" before any
    // QR is ever emitted. Fetch the current version so pairing actually works;
    // fall back to Baileys' default if the lookup fails (offline, blocked).
    let version: unknown;
    try {
      const fetcher = module.fetchLatestBaileysVersion;
      if (typeof fetcher === 'function') {
        const result = await Promise.race([
          fetcher(),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 10_000)),
        ]);
        if (result && typeof result === 'object') {
          const candidate = (result as { version?: unknown; error?: unknown }).version;
          if (candidate) version = candidate;
          const err = (result as { error?: unknown }).error;
          if (err) {
            this.log('warn', 'could not fetch latest Baileys version', {
              error: messageOf(err),
            });
          }
        }
      }
    } catch (error) {
      this.log('warn', 'could not fetch latest Baileys version', {
        error: messageOf(error),
      });
    }

    const raw = module.makeWASocket({
      auth: auth.state,
      ...(version ? { version } : {}),
      browser: [this.options.deviceName ?? 'Auto-Reach', 'Chrome', '1.0.0'],
      syncFullHistory: false,
      markOnlineOnConnect: false,
      // Baileys logs its handshake at `info`, including ephemeral key material.
      // Our own logger covers connection state; this one is only for warnings.
      logger: pino({ level: 'warn' }),
    });

    raw.ev.on('creds.update', () => {
      const save = auth.saveCreds().catch((error: unknown) => {
        this.log('warn', 'could not persist credentials', { error: messageOf(error) });
      });
      this.pendingCredsSave = save.finally(() => {
        if (this.pendingCredsSave === save) this.pendingCredsSave = null;
      });
    });

    const socket: BaileysSocket = {
      ev: raw.ev as unknown as BaileysSocket['ev'],
      sendText: async (jid, text) => raw.sendMessage(jid, { text }),
      requestPairingCode: (phoneNumber) => raw.requestPairingCode(phoneNumber),
      end: (error?: Error) => {
        raw.end(error);
      },
      user: raw.user,
    };

    requestPairingCodeOnQr(socket, {
      pairingNumber: this.options.pairingNumber ?? null,
      registered,
      logger: this.options.logger,
      onPairingCode: this.options.onPairingCode,
    });

    return { socket };
  }
}

export interface PairingRequestOptions {
  pairingNumber: string | null;
  /** An already-linked device is never asked for a code. */
  registered: boolean;
  onPairingCode?: (code: string) => void;
  logger?: WhatsAppLogger;
}

/**
 * Ask for a pairing code at the only moment WhatsApp accepts one: after the
 * socket has negotiated its handshake and emitted a QR payload.
 *
 * Calling `requestPairingCode` right after `makeWASocket` is the mistake this
 * guards against. It looks harmless, but the call goes through `sendNode` →
 * `waitForSocketOpen`, which rejects with `Boom('Connection Closed')` before the
 * socket is live, and the CLI then dies with exactly that message and no QR.
 */
export function requestPairingCodeOnQr(
  socket: BaileysSocket,
  options: PairingRequestOptions,
): void {
  const phone = options.pairingNumber;
  if (!phone || options.registered) return;

  let requested = false;
  socket.ev.on('connection.update', (raw) => {
    if (requested) return;
    const update = (raw ?? {}) as ConnectionUpdate;
    if (!update.qr) return;

    requested = true;
    void socket
      .requestPairingCode(phone)
      .then((code) => {
        options.logger?.info({}, 'pairing code issued; enter it under Linked devices');
        options.onPairingCode?.(code);
      })
      .catch((error: unknown) => {
        // The QR the caller is already printing stays the fallback.
        options.logger?.warn(
          { error: messageOf(error) },
          'pairing code request failed; scan the QR instead',
        );
      });
  });
}

interface BaileysModule {
  makeWASocket(config: Record<string, unknown>): {
    ev: { on(event: string, listener: (...args: unknown[]) => void): void };
    sendMessage(
      jid: string,
      content: { text: string },
    ): Promise<{ key?: { id?: string | null } | null } | null | undefined>;
    requestPairingCode(phoneNumber: string): Promise<string>;
    end(error?: Error): void;
    user?: { id?: string | null } | null;
  };
  useMultiFileAuthState(dir: string): Promise<{
    state: unknown;
    saveCreds: () => Promise<void>;
  }>;
  fetchLatestBaileysVersion?: (options?: unknown) => Promise<{
    version: unknown;
    isLatest: boolean;
    error?: unknown;
  } | null>;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new SendTimeoutError(timeoutMs)), timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

