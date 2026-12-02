import { sha256Hex } from '../../utils/hash.js';
import type {
  ConnectionStatus,
  IncomingHandler,
  IncomingMessage,
  MessagingProvider,
  OutgoingMessage,
  ProviderMeta,
  SendMessageResult,
} from '../contracts.js';

export interface SimulatedWhatsAppOptions {
  clock?: () => Date;
  /** Scenario used when the caller does not supply one on the message. */
  defaultScenario?: string;
}

/**
 * In-memory WhatsApp boundary.
 *
 * It records what *would* have been sent and returns a `simulated: true` result.
 * It never opens a socket, never contacts WhatsApp, and never invents a real
 * recipient. Inbound replies are injected explicitly with `injectIncoming`,
 * which feeds the same handler the real listener will use.
 */
export class SimulatedWhatsAppProvider implements MessagingProvider {
  readonly meta: ProviderMeta = {
    name: 'simulated-whatsapp',
    mode: 'simulation',
    simulated: true,
  };

  private readonly clock: () => Date;
  private readonly defaultScenario: string;
  private readonly byProviderId = new Map<string, SendMessageResult>();
  private readonly byIdempotencyKey = new Map<string, SendMessageResult>();
  private readonly sent: OutgoingMessage[] = [];
  private readonly inbound: IncomingMessage[] = [];
  private handler: IncomingHandler | null = null;

  constructor(options: SimulatedWhatsAppOptions = {}) {
    this.clock = options.clock ?? (() => new Date());
    this.defaultScenario = options.defaultScenario ?? 'happy';
  }

  async sendMessage(input: OutgoingMessage): Promise<SendMessageResult> {
    // A retry after an ambiguous worker failure must not create a second send.
    const previous = this.byIdempotencyKey.get(input.idempotencyKey);
    if (previous) return previous;

    const scenario = input.scenario ?? this.defaultScenario;
    const providerMessageId = `wamid.sim.${sha256Hex(input.idempotencyKey).slice(0, 20)}`;

    if (scenario === 'send_failure') {
      const result: SendMessageResult = {
        provider: this.meta.name,
        providerMessageId: null,
        status: 'failed',
        simulated: true,
        sentAt: null,
        error: { code: 'simulated_send_failure', message: 'Simulated provider rejected the message' },
      };
      this.remember(input, result);
      return result;
    }

    if (scenario === 'uncertain_send') {
      const result: SendMessageResult = {
        provider: this.meta.name,
        providerMessageId,
        status: 'uncertain',
        simulated: true,
        sentAt: null,
        error: { code: 'simulated_uncertain', message: 'Simulated provider did not confirm delivery' },
      };
      this.remember(input, result);
      return result;
    }

    const result: SendMessageResult = {
      provider: this.meta.name,
      providerMessageId,
      status: 'sent',
      simulated: true,
      sentAt: this.clock(),
    };
    this.remember(input, result);
    return result;
  }

  /**
   * Reconciliation, not re-sending. An uncertain simulated send settles as
   * `sent`, which is what the real provider query would report.
   */
  async queryMessage(providerMessageId: string): Promise<SendMessageResult | null> {
    const result = this.byProviderId.get(providerMessageId);
    if (!result) return null;
    if (result.status !== 'uncertain') return result;

    const settled: SendMessageResult = {
      ...result,
      status: 'sent',
      sentAt: this.clock(),
      error: undefined,
    };
    this.byProviderId.set(providerMessageId, settled);
    return settled;
  }

  onMessage(handler: IncomingHandler): void {
    this.handler = handler;
  }

  async getConnectionStatus(): Promise<ConnectionStatus> {
    return { provider: this.meta.name, status: 'simulated' };
  }

  /**
   * Controlled inbound injection. This is the simulation equivalent of the
   * WhatsApp listener calling its handler — same payload, same downstream path.
   */
  async injectIncoming(input: {
    fromPhone: string;
    text: string;
    providerMessageId?: string;
    messageType?: IncomingMessage['messageType'];
    scenario?: string;
    receivedAt?: Date;
  }): Promise<IncomingMessage> {
    if (!this.handler) {
      throw new Error('No inbound handler is registered on the simulated WhatsApp provider');
    }

    const providerMessageId =
      input.providerMessageId ??
      `wamid.sim.in.${sha256Hex(`${input.fromPhone}|${input.text}|${this.inbound.length}`).slice(0, 20)}`;

    const message: IncomingMessage = {
      provider: this.meta.name,
      providerMessageId,
      fromPhone: input.fromPhone,
      text: input.text,
      messageType: input.messageType ?? 'text',
      receivedAt: input.receivedAt ?? this.clock(),
      simulated: true,
      scenario: input.scenario,
    };

    this.inbound.push(message);
    await this.handler(message);
    return message;
  }

  /** Test/diagnostic access. Never used by workflow code. */
  listSent(): readonly OutgoingMessage[] {
    return this.sent;
  }

  listInbound(): readonly IncomingMessage[] {
    return this.inbound;
  }

  private remember(input: OutgoingMessage, result: SendMessageResult): void {
    this.sent.push(input);
    this.byIdempotencyKey.set(input.idempotencyKey, result);
    if (result.providerMessageId) {
      this.byProviderId.set(result.providerMessageId, result);
    }
  }
}
