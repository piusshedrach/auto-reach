import type { Env } from '../../config/env.js';
import { BaileysWhatsAppProvider, type WhatsAppLogger } from './baileys.provider.js';

export {
  BaileysWhatsAppProvider,
  type BaileysProviderOptions,
  type BaileysSocket,
  type SocketBundle,
  type WhatsAppLogger,
} from './baileys.provider.js';
export { SendRateLimiter, type RateLimitDecision } from './rate-limit.js';
export { extractText, normalizeInbound, phoneFromJid, toJid } from './normalize.js';

export interface CreateWhatsAppOptions {
  logger?: WhatsAppLogger;
  /** Called with a QR payload when no pairing number is configured. */
  onQr?: (qr: string) => void;
  onPairingCode?: (code: string) => void;
  /**
   * Override the pairing number for this run. `undefined` keeps the value from
   * config; `null` forces the QR path even when a pairing number is configured.
   */
  pairingNumber?: string | null;
}

/**
 * Build the real WhatsApp adapter from validated configuration.
 *
 * Construction opens nothing: no socket, no credentials read, no network. The
 * process stays silent until `connect()` is called, so a server that fails its
 * other startup checks never links a device by accident.
 */
export function createBaileysProvider(
  config: Env,
  options: CreateWhatsAppOptions = {},
): BaileysWhatsAppProvider {
  return new BaileysWhatsAppProvider({
    authDir: config.WHATSAPP_AUTH_DIR,
    pairingNumber:
      options.pairingNumber === undefined
        ? (config.WHATSAPP_PAIRING_NUMBER ?? null)
        : (options.pairingNumber ?? null),
    deviceName: config.WHATSAPP_DEVICE_NAME,
    sendsPerMinute: config.WHATSAPP_SENDS_PER_MINUTE,
    recipientCooldownMs: config.WHATSAPP_RECIPIENT_COOLDOWN_MS,
    sendTimeoutMs: config.WHATSAPP_SEND_TIMEOUT_MS,
    logger: options.logger,
    onQr: options.onQr,
    onPairingCode: options.onPairingCode,
  });
}
