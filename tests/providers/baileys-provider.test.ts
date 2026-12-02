import { describe, expect, it } from 'vitest';
import type { IncomingMessage } from '../../src/providers/contracts.js';
import {
  BaileysWhatsAppProvider,
  requestPairingCodeOnQr,
  type BaileysSocket,
  type BaileysProviderOptions,
} from '../../src/providers/whatsapp/baileys.provider.js';

type Sent = { key?: { id?: string | null } | null } | null | undefined;

class FakeSocket implements BaileysSocket {
  readonly handlers = new Map<string, Array<(arg: unknown) => void>>();
  readonly sent: Array<{ jid: string; text: string }> = [];
  ended = false;
  response: Promise<Sent> = Promise.resolve({ key: { id: 'wamid.out.1' } });

  readonly ev = {
    on: (event: string, handler: (arg: unknown) => void): void => {
      const list = this.handlers.get(event) ?? [];
      list.push(handler);
      this.handlers.set(event, list);
    },
  };

  async sendText(jid: string, text: string): Promise<Sent> {
    this.sent.push({ jid, text });
    return this.response;
  }

  async requestPairingCode(): Promise<string> {
    return 'ABCD-EFGH';
  }

  end(): void {
    this.ended = true;
  }

  emit(event: string, payload: unknown): void {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(overrides: Partial<BaileysProviderOptions> = {}) {
  const socket = new FakeSocket();
  const provider = new BaileysWhatsAppProvider({
    authDir: 'unused',
    sendTimeoutMs: 20,
    recipientCooldownMs: 0,
    createSocket: async () => ({ socket }),
    ...overrides,
  });
  return { socket, provider };
}

async function connected(overrides: Partial<BaileysProviderOptions> = {}) {
  const harness = setup(overrides);
  await harness.provider.connect();
  harness.socket.emit('connection.update', { connection: 'open' });
  return harness;
}

describe('requestPairingCodeOnQr', () => {
  it('waits for the QR stage before asking for a code, and asks once', async () => {
    const socket = new FakeSocket();
    const codes: string[] = [];
    let requests = 0;
    socket.requestPairingCode = async () => {
      requests += 1;
      return 'ABCD-EFGH';
    };

    requestPairingCodeOnQr(socket, {
      pairingNumber: '2349152300793',
      registered: false,
      onPairingCode: (code) => codes.push(code),
    });

    // Nothing before WhatsApp answers: this is the "Connection Closed" bug.
    expect(requests).toBe(0);
    socket.emit('connection.update', { connection: 'connecting' });
    expect(requests).toBe(0);

    socket.emit('connection.update', { qr: '2@first' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toBe(1);
    expect(codes).toEqual(['ABCD-EFGH']);

    // A refreshed QR must not issue a second code.
    socket.emit('connection.update', { qr: '2@second' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(requests).toBe(1);
  });

  it('never asks a device that is already linked', () => {
    const socket = new FakeSocket();
    let requests = 0;
    socket.requestPairingCode = async () => {
      requests += 1;
      return 'ABCD-EFGH';
    };

    requestPairingCodeOnQr(socket, { pairingNumber: '2349152300793', registered: true });
    socket.emit('connection.update', { qr: '2@first' });

    expect(requests).toBe(0);
  });

  it('leaves the QR as the fallback when the request is refused', async () => {
    const socket = new FakeSocket();
    socket.requestPairingCode = async () => {
      throw new Error('Connection Closed');
    };

    requestPairingCodeOnQr(socket, { pairingNumber: '2349152300793', registered: false });
    socket.emit('connection.update', { qr: '2@first' });

    // A rejection must not surface as an unhandled rejection.
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
});

const message = {
  businessId: 'biz_1',
  conversationId: 'cnv_1',
  phone: '+2348031234567',
  body: 'Good afternoon',
  idempotencyKey: 'outreach:1',
  messageId: 'msg_1',
  kind: 'outreach' as const,
};

describe('BaileysWhatsAppProvider', () => {
  it('identifies itself as a real, non-simulated provider', async () => {
    const { provider } = setup();
    expect(provider.meta).toEqual({
      name: 'baileys-whatsapp',
      mode: 'production',
      simulated: false,
    });
    await expect(provider.getConnectionStatus()).resolves.toEqual({
      provider: 'baileys-whatsapp',
      status: 'disconnected',
    });
  });

  it('refuses a number that is not E.164 without touching the socket', async () => {
    const { socket, provider } = await connected();

    const result = await provider.sendMessage({ ...message, phone: '08031234567' });

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('invalid_recipient');
    expect(socket.sent).toHaveLength(0);
  });

  it('reports a failure, not an uncertainty, when nothing was transmitted', async () => {
    const { provider } = setup();

    const result = await provider.sendMessage(message);

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('not_connected');
    expect(result.simulated).toBe(false);
  });

  it('sends to the user JID and reports the provider message id', async () => {
    const { socket, provider } = await connected();

    const result = await provider.sendMessage(message);

    expect(socket.sent).toEqual([
      { jid: '2348031234567@s.whatsapp.net', text: 'Good afternoon' },
    ]);
    expect(result).toMatchObject({
      status: 'sent',
      provider: 'baileys-whatsapp',
      providerMessageId: 'wamid.out.1',
      simulated: false,
    });
    expect(result.sentAt).toBeInstanceOf(Date);
  });

  it('treats a timeout as uncertain and resolves the real id later', async () => {
    const { socket, provider } = await connected();
    const pending = deferred<Sent>();
    socket.response = pending.promise;

    const result = await provider.sendMessage(message);

    expect(result.status).toBe('uncertain');
    expect(result.error?.code).toBe('timeout');
    const localId = result.providerMessageId;
    expect(localId).toMatch(/^wa_/);

    // Reconciliation must see "still uncertain", never "sent" or "failed".
    await expect(provider.queryMessage(localId!)).resolves.toMatchObject({
      status: 'uncertain',
    });

    pending.resolve({ key: { id: 'wamid.late.1' } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    await expect(provider.queryMessage(localId!)).resolves.toMatchObject({
      status: 'sent',
      providerMessageId: 'wamid.late.1',
    });
  });

  it('reports a definite refusal as failed, which is safe to retry', async () => {
    const { socket, provider } = await connected();
    socket.response = Promise.reject(
      Object.assign(new Error('item-not-found'), { output: { statusCode: 404 } }),
    );

    const result = await provider.sendMessage(message);

    expect(result.status).toBe('failed');
    expect(result.error).toMatchObject({ code: 'recipient_rejected' });
  });

  it('keeps a network error uncertain so the message is not sent twice', async () => {
    const { socket, provider } = await connected();
    socket.response = Promise.reject(
      Object.assign(new Error('connection closed'), { output: { statusCode: 428 } }),
    );

    const result = await provider.sendMessage(message);

    expect(result.status).toBe('uncertain');
    expect(result.error?.code).toBe('send_error');
    expect(result.providerMessageId).toMatch(/^wa_/);
  });

  it('blocks a burst beyond the configured budget', async () => {
    const { provider } = await connected({ sendsPerMinute: 1 });

    expect((await provider.sendMessage(message)).status).toBe('sent');

    const second = await provider.sendMessage({ ...message, phone: '+2348031234568' });
    expect(second.status).toBe('failed');
    expect(second.error?.code).toBe('rate_limited');
  });

  it('normalises inbound replies and ignores the ones that are not replies', async () => {
    const { socket, provider } = await connected();
    const received: IncomingMessage[] = [];
    provider.onMessage(async (incoming) => {
      received.push(incoming);
    });

    socket.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'wamid.in.1', remoteJid: '2348031234567@s.whatsapp.net', fromMe: false },
          message: { conversation: 'Yes, I am interested' },
          messageTimestamp: 1_763_000_000,
        },
        {
          key: { id: 'wamid.in.2', remoteJid: '2348031234567@s.whatsapp.net', fromMe: true },
          message: { conversation: 'our own message' },
        },
        {
          key: { id: 'wamid.in.3', remoteJid: '120363000000000000@g.us', fromMe: false },
          message: { conversation: 'group chatter' },
        },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      providerMessageId: 'wamid.in.1',
      fromPhone: '+2348031234567',
      text: 'Yes, I am interested',
      simulated: false,
    });
  });

  it('ignores history sync, which is not a reply', async () => {
    const { socket, provider } = await connected();
    const received: IncomingMessage[] = [];
    provider.onMessage(async (incoming) => {
      received.push(incoming);
    });

    socket.emit('messages.upsert', {
      type: 'append',
      messages: [
        {
          key: { id: 'wamid.old.1', remoteJid: '2348031234567@s.whatsapp.net' },
          message: { conversation: 'old message from last year' },
        },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(received).toHaveLength(0);
  });

  it('confirms an uncertain send from a delivery receipt', async () => {
    const { socket, provider } = await connected();

    socket.emit('messages.update', [{ key: { id: 'wamid.receipt.1' }, update: { status: 3 } }]);

    await expect(provider.queryMessage('wamid.receipt.1')).resolves.toMatchObject({
      status: 'sent',
      simulated: false,
    });
  });

  it('replaces a socket that WhatsApp closed with a retryable code', async () => {
    const sockets: FakeSocket[] = [];
    const provider = new BaileysWhatsAppProvider({
      authDir: 'unused',
      reconnectDelayMs: 1,
      createSocket: async () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return { socket };
      },
    });

    await provider.connect();
    expect(sockets).toHaveLength(1);

    // 515 restartRequired is what WhatsApp sends right after a pairing.
    sockets[0]!.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 515 }, message: 'restart' } },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(sockets).toHaveLength(2);
    expect(sockets[0]!.ended).toBe(true);

    sockets[1]!.emit('connection.update', { connection: 'open' });
    await expect(provider.waitUntilConnected(50)).resolves.toBeUndefined();
    await provider.close();
  });

  it('does not reconnect after a logout, which needs a new pairing', async () => {
    const sockets: FakeSocket[] = [];
    const provider = new BaileysWhatsAppProvider({
      authDir: 'unused',
      reconnectDelayMs: 1,
      createSocket: async () => {
        const socket = new FakeSocket();
        sockets.push(socket);
        return { socket };
      },
    });

    await provider.connect();
    sockets[0]!.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 }, message: 'logged out' } },
    });

    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(sockets).toHaveLength(1);
    await expect(provider.getConnectionStatus()).resolves.toMatchObject({ status: 'disconnected' });
    await provider.close();
  });

  it('reports why the last connection closed when connecting times out', async () => {
    const { socket, provider } = setup();
    await provider.connect();
    socket.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 401 }, message: 'logged out' } },
    });

    await expect(provider.waitUntilConnected(10)).rejects.toThrow(/401: logged out/);
  });

  it('survives an inbound handler that throws', async () => {
    const { socket, provider } = await connected();
    provider.onMessage(async () => {
      throw new Error('database is locked');
    });

    socket.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { id: 'wamid.in.9', remoteJid: '2348031234567@s.whatsapp.net' },
          message: { conversation: 'hello' },
        },
      ],
    });

    await new Promise((resolve) => setTimeout(resolve, 0));
    await expect(provider.getConnectionStatus()).resolves.toMatchObject({ status: 'connected' });
  });
});
