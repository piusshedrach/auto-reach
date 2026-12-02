/**
 * Vercel deployment adapter (plan §13).
 *
 * The adapter owns every Vercel-specific detail: project creation, the file
 * upload format, build-state polling, and URL shape. Nothing outside this file
 * names a Vercel endpoint, so replacing the provider means writing another
 * `DeploymentProvider` and changing `DEPLOYMENT_PROVIDER`.
 *
 * Rules that shape this file:
 *   - A deployment is only `deployed` once Vercel reports the build READY, the
 *     URL passes validation, and the URL is reachable without a login. An
 *     accepted request is not a success.
 *   - Vercel accounts commonly protect every deployment behind Vercel
 *     Authentication, which would send a prospect to a Vercel login page. The
 *     adapter clears that protection on the project and fails the deployment if
 *     the URL is still not public.
 *   - Every failure returns a `DeploymentResult` instead of throwing, so the
 *     deployment service records the failure and does not enqueue a follow-up.
 *   - `build-report.json` is internal validation state and is never published.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { sha256Hex } from '../../utils/hash.js';
import type {
  DeploymentInput,
  DeploymentProvider,
  DeploymentResult,
  DeploymentState,
  DeploymentStatus,
  ProviderMeta,
} from '../contracts.js';

export type VercelTarget = 'preview' | 'production';

export interface VercelResponse {
  ok: boolean;
  status: number;
  headers?: { get(name: string): string | null };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type VercelFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    redirect?: 'follow' | 'manual';
    signal?: AbortSignal;
  },
) => Promise<VercelResponse>;

export interface VercelLogger {
  info(context: Record<string, unknown>, message: string): void;
  warn(context: Record<string, unknown>, message: string): void;
}

export interface VercelDeploymentOptions {
  token: string;
  teamId?: string | null;
  /** Preview deployments keep production aliases untouched. */
  target?: VercelTarget;
  apiBaseUrl?: string;
  /** Ceiling for the whole build, including polling. */
  timeoutMs?: number;
  pollIntervalMs?: number;
  /** Ceiling for a single HTTP call. */
  requestTimeoutMs?: number;
  /**
   * How many times the deployed URL is fetched before it is declared public.
   * A fresh deployment can briefly answer 404 while the alias propagates.
   */
  publicCheckAttempts?: number;
  /** Hosts a deployment URL may use. Anything else is rejected. */
  urlHostSuffixes?: readonly string[];
  fetchImpl?: VercelFetch;
  sleep?: (ms: number) => Promise<void>;
  logger?: VercelLogger;
  now?: () => number;
}

/** Files larger than this are refused rather than silently truncated. */
const MAX_FILES = 2_000;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const DEFAULT_API_BASE = 'https://api.vercel.com';
const DEFAULT_HOST_SUFFIXES: readonly string[] = ['.vercel.app'];

const SKIP_DIRECTORIES = new Set(['.git', 'node_modules']);
/** Internal artifacts that must not be published. */
const SKIP_FILES = new Set(['build-report.json']);

interface CollectedFile {
  file: string;
  data: string;
  /**
   * Required. Without it Vercel reads `data` as UTF-8 and publishes the base64
   * text itself, so the site serves a wall of gibberish.
   */
  encoding: 'base64';
}

interface DeploymentBody {
  id?: unknown;
  url?: unknown;
  readyState?: unknown;
  errorMessage?: unknown;
}

type VercelState =
  | 'QUEUED'
  | 'INITIALIZING'
  | 'BUILDING'
  | 'READY'
  | 'ERROR'
  | 'CANCELED'
  | 'CANCELLED';

class VercelRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'VercelRequestError';
  }
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export class VercelDeploymentProvider implements DeploymentProvider {
  readonly meta: ProviderMeta = {
    name: 'vercel',
    mode: 'production',
    simulated: false,
  };

  private readonly token: string;
  private readonly teamId: string | null;
  private readonly target: VercelTarget;
  private readonly apiBaseUrl: string;
  private readonly timeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly requestTimeoutMs: number;
  private readonly publicCheckAttempts: number;
  private readonly urlHostSuffixes: readonly string[];
  private readonly fetchImpl: VercelFetch;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly logger?: VercelLogger;
  private readonly now: () => number;

  constructor(options: VercelDeploymentOptions) {
    if (!options.token.trim()) {
      throw new Error('VercelDeploymentProvider requires a token');
    }

    this.token = options.token;
    this.teamId = options.teamId ?? null;
    this.target = options.target ?? 'preview';
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_API_BASE).replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 300_000;
    this.pollIntervalMs = options.pollIntervalMs ?? 3_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 60_000;
    this.publicCheckAttempts = options.publicCheckAttempts ?? 4;
    this.urlHostSuffixes = options.urlHostSuffixes ?? DEFAULT_HOST_SUFFIXES;
    this.fetchImpl =
      options.fetchImpl ??
      ((url, init) => fetch(url, init as RequestInit) as unknown as Promise<VercelResponse>);
    this.sleep = options.sleep ?? defaultSleep;
    this.logger = options.logger;
    this.now = options.now ?? Date.now;
  }

  async deploy(input: DeploymentInput): Promise<DeploymentResult> {
    try {
      return await this.deployOnce(input);
    } catch (error) {
      if (error instanceof VercelRequestError) {
        this.logger?.warn(
          { code: error.code, status: error.status, project: input.projectName },
          'deployment failed',
        );
        return this.failure(error.code, error.message);
      }

      return this.failure(
        'deployment_error',
        error instanceof Error ? error.message : 'Vercel deployment failed',
      );
    }
  }

  async getStatus(deploymentId: string): Promise<DeploymentStatus | null> {
    const body = await this.pollDeployment(deploymentId).catch(() => null);
    if (!body) return null;

    const state = this.mapState(body.readyState);
    const url = state === 'deployed' ? this.verifiedUrl(body.url) : null;

    return {
      provider: this.meta.name,
      externalDeploymentId: deploymentId,
      state,
      url,
      error:
        state === 'failed'
          ? {
              code: 'deployment_build_failed',
              message: this.messageOf(body) ?? 'Vercel reported a failed build',
            }
          : null,
    };
  }

  async cancel(deploymentId: string): Promise<void> {
    const response = await this.request(`/v12/deployments/${encodeURIComponent(deploymentId)}/cancel`, {
      method: 'PATCH',
    });

    // A finished deployment cannot be cancelled; that is not an error.
    if (response.status === 404 || response.status === 400) return;
    if (!response.ok) {
      throw new Error(`Vercel refused to cancel deployment (${response.status})`);
    }
  }

  private async deployOnce(input: DeploymentInput): Promise<DeploymentResult> {
    const websiteDir = path.resolve(input.workspaceDir, 'website');
    const files = await this.collectFiles(websiteDir);
    const name = this.projectName(input.projectName);

    await this.ensureProject(name);
    await this.clearDeploymentProtection(name);

    const created = await this.createDeployment(name, files);
    const deploymentId = typeof created.id === 'string' ? created.id : '';
    if (!deploymentId) {
      throw new VercelRequestError(
        'deployment_api_error',
        'Vercel accepted the deployment but returned no deployment id',
      );
    }

    this.logger?.info(
      {
        project: name,
        deploymentId,
        files: files.length,
        target: this.target,
      },
      'deployment created',
    );

    const body = await this.waitForBuild(deploymentId);
    const state = this.mapState(body.readyState);

    if (state === 'failed') {
      return this.failure(
        'deployment_build_failed',
        this.messageOf(body) ?? 'Vercel reported a failed build',
        deploymentId,
      );
    }
    if (state === 'cancelled') {
      return this.failure('deployment_cancelled', 'Vercel build was cancelled', deploymentId);
    }

    const url = this.verifiedUrl(body.url);
    if (!url) {
      return this.failure(
        'deployment_url_invalid',
        `Vercel returned a URL that is not on an allowed host: ${String(body.url ?? '(none)')}`,
        deploymentId,
      );
    }

    const reachability = await this.checkPubliclyReachable(url);
    if (!reachability.ok) {
      return this.failure(
        'deployment_not_public',
        `The build is ready at ${url} but the URL is not publicly reachable ` +
          `(${reachability.detail}). Vercel Deployment Protection is enabled on the project; ` +
          'the adapter clears it on each deploy, so check that the token may change project ' +
          'settings.',
        deploymentId,
      );
    }

    return {
      provider: this.meta.name,
      externalDeploymentId: deploymentId,
      url,
      status: 'deployed',
      simulated: false,
    };
  }

  private async ensureProject(name: string): Promise<void> {
    const response = await this.request('/v10/projects', {
      method: 'POST',
      body: JSON.stringify({ name, framework: null }),
    });

    if (response.ok) return;

    const body = await this.jsonOf(response);
    const code = this.errorCode(body);

    // Re-running a generation must reuse the project, not fail or duplicate it.
    if (response.status === 409 || code === 'project_already_exists') return;

    throw this.requestError(response.status, body, 'create project');
  }

  /**
   * Disable Vercel Authentication on the project.
   *
   * Vercel protects all deployments by default on many accounts, so a preview
   * URL answers with a login redirect. Sharing that with a prospect is worse
   * than not sharing a link at all. A refusal here is not fatal on its own —
   * the reachability check below makes the final call — but it is logged.
   */
  private async clearDeploymentProtection(name: string): Promise<void> {
    try {
      const response = await this.request(
        `/v9/projects/${encodeURIComponent(name)}`,
        { method: 'PATCH', body: JSON.stringify({ ssoProtection: null }) },
      );

      if (!response.ok) {
        this.logger?.warn(
          { project: name, status: response.status },
          'could not clear Vercel deployment protection',
        );
      }
    } catch (error) {
      this.logger?.warn(
        { project: name, error: error instanceof Error ? error.message : String(error) },
        'could not clear Vercel deployment protection',
      );
    }
  }

  /**
   * Fetch the deployment anonymously, exactly as a prospect would.
   *
   * Redirects are not followed: a redirect to `vercel.com/sso-api` is the login
   * wall, and that is a failure rather than a success with a slow first paint.
   */
  private async checkPubliclyReachable(
    url: string,
  ): Promise<{ ok: true } | { ok: false; detail: string }> {
    let detail = 'no response';

    for (let attempt = 1; attempt <= this.publicCheckAttempts; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

      try {
        const response = await this.fetchImpl(url, {
          method: 'GET',
          headers: { accept: 'text/html' },
          redirect: 'manual',
          signal: controller.signal,
        });

        if (response.status >= 200 && response.status < 300) return { ok: true };

        const location = response.headers?.get('location') ?? '';
        detail = `HTTP ${response.status}${location ? ` → ${location}` : ''}`;

        // A login wall will never resolve itself; do not burn the retries.
        if (response.status >= 300 && response.status < 400 && this.isVercelHost(location)) {
          return { ok: false, detail };
        }
      } catch (error) {
        detail = controller.signal.aborted
          ? `no response within ${this.requestTimeoutMs}ms`
          : `request failed: ${error instanceof Error ? error.message : String(error)}`;
      } finally {
        clearTimeout(timer);
      }

      if (attempt < this.publicCheckAttempts) await this.sleep(this.pollIntervalMs);
    }

    return { ok: false, detail };
  }

  private async createDeployment(name: string, files: CollectedFile[]): Promise<DeploymentBody> {
    const payload: Record<string, unknown> = {
      name,
      files,
      projectSettings: { framework: null },
    };
    if (this.target === 'production') payload.target = 'production';

    const response = await this.request('/v13/deployments', {
      method: 'POST',
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const body = await this.jsonOf(response);
      throw this.requestError(response.status, body, 'create deployment');
    }

    return (await this.jsonOf(response)) as DeploymentBody;
  }

  private async waitForBuild(deploymentId: string): Promise<DeploymentBody> {
    const deadline = this.now() + this.timeoutMs;

    for (;;) {
      const body = await this.pollDeployment(deploymentId);
      const state = this.mapState(body.readyState);

      if (state === 'deployed' || state === 'failed' || state === 'cancelled') {
        return body;
      }

      if (this.now() + this.pollIntervalMs > deadline) {
        await this.cancel(deploymentId).catch(() => undefined);
        throw new VercelRequestError(
          'deployment_timeout',
          `Vercel build did not finish within ${this.timeoutMs}ms`,
        );
      }

      await this.sleep(this.pollIntervalMs);
    }
  }

  private async pollDeployment(deploymentId: string): Promise<DeploymentBody> {
    const response = await this.request(
      `/v13/deployments/${encodeURIComponent(deploymentId)}`,
      { method: 'GET' },
    );

    const body = await this.jsonOf(response);
    if (!response.ok) throw this.requestError(response.status, body, 'read deployment');
    return body as DeploymentBody;
  }

  private async collectFiles(websiteDir: string): Promise<CollectedFile[]> {
    const root = await stat(websiteDir).catch(() => null);
    if (!root?.isDirectory()) {
      throw new VercelRequestError(
        'deployment_source_missing',
        `No generated website at 'website' in the business workspace`,
      );
    }

    const index = await stat(path.join(websiteDir, 'index.html')).catch(() => null);
    if (!index?.isFile()) {
      throw new VercelRequestError(
        'deployment_source_missing',
        'The website workspace has no index.html',
      );
    }

    const files: CollectedFile[] = [];
    let totalBytes = 0;

    const walk = async (relative: string): Promise<void> => {
      const entries = await readdir(path.join(websiteDir, relative), { withFileTypes: true });
      for (const entry of entries) {
        const childRelative = relative ? `${relative}/${entry.name}` : entry.name;

        if (entry.isDirectory()) {
          if (SKIP_DIRECTORIES.has(entry.name)) continue;
          await walk(childRelative);
          continue;
        }
        if (!entry.isFile() || SKIP_FILES.has(entry.name) || entry.name.startsWith('.')) {
          continue;
        }

        const bytes = await readFile(path.join(websiteDir, childRelative));
        totalBytes += bytes.byteLength;

        if (files.length >= MAX_FILES || totalBytes > MAX_TOTAL_BYTES) {
          throw new VercelRequestError(
            'deployment_too_large',
            `The website exceeds the upload limit (${MAX_FILES} files, ${MAX_TOTAL_BYTES} bytes)`,
          );
        }

        files.push({
          file: childRelative,
          data: bytes.toString('base64'),
          encoding: 'base64',
        });
      }
    };

    await walk('');
    return files;
  }

  /**
   * Deterministic, Vercel-safe name. The pipeline already derives it from the
   * business id and generation version; sanitising here keeps a malformed value
   * from producing an opaque API error.
   */
  private projectName(raw: string): string {
    const cleaned = raw
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 52)
      .replace(/-$/g, '');

    if (cleaned.length > 0) return cleaned;

    return `site-${sha256Hex(raw).slice(0, 12)}`;
  }

  private verifiedUrl(value: unknown): string | null {
    if (typeof value !== 'string' || value.trim() === '') return null;

    const candidate = /^https?:\/\//i.test(value) ? value : `https://${value}`;

    let url: URL;
    try {
      url = new URL(candidate);
    } catch {
      return null;
    }

    if (url.protocol !== 'https:') return null;
    if (url.username || url.password) return null;
    if (url.hostname !== url.hostname.toLowerCase()) return null;

    const allowed = this.urlHostSuffixes.some((suffix) => url.hostname.endsWith(suffix));
    if (!allowed) return null;

    return url.toString();
  }

  /** True when a redirect target is Vercel's own auth/sso page. */
  private isVercelHost(location: string): boolean {
    try {
      const host = new URL(location).hostname.toLowerCase();
      return host === 'vercel.com' || host.endsWith('.vercel.com');
    } catch {
      return false;
    }
  }

  private mapState(value: unknown): DeploymentState {
    const state = typeof value === 'string' ? (value.toUpperCase() as VercelState) : 'QUEUED';

    switch (state) {
      case 'READY':
        return 'deployed';
      case 'ERROR':
        return 'failed';
      case 'CANCELED':
      case 'CANCELLED':
        return 'cancelled';
      case 'BUILDING':
        return 'deploying';
      default:
        return 'queued';
    }
  }

  private messageOf(body: DeploymentBody): string | null {
    if (typeof body.errorMessage === 'string' && body.errorMessage.trim()) {
      return body.errorMessage;
    }
    return null;
  }

  private failure(
    code: string,
    message: string,
    externalDeploymentId: string | null = null,
  ): DeploymentResult {
    return {
      provider: this.meta.name,
      externalDeploymentId,
      url: null,
      status: 'failed',
      simulated: false,
      error: { code, message },
    };
  }

  private async request(
    endpoint: string,
    init: { method: string; body?: string },
  ): Promise<VercelResponse> {
    const url = new URL(`${this.apiBaseUrl}${endpoint}`);
    if (this.teamId) url.searchParams.set('teamId', this.teamId);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);

    try {
      return await this.fetchImpl(url.toString(), {
        method: init.method,
        headers: {
          authorization: `Bearer ${this.token}`,
          'content-type': 'application/json',
          accept: 'application/json',
        },
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: controller.signal,
      });
    } catch (error) {
      const reason = controller.signal.aborted
        ? `Vercel request timed out after ${this.requestTimeoutMs}ms`
        : `Vercel request failed: ${error instanceof Error ? error.message : String(error)}`;
      throw new VercelRequestError(
        controller.signal.aborted ? 'deployment_timeout' : 'deployment_network_error',
        reason,
      );
    } finally {
      clearTimeout(timer);
    }
  }

  private async jsonOf(response: VercelResponse): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      return null;
    }
  }

  private errorCode(body: unknown): string | null {
    if (typeof body !== 'object' || body === null) return null;
    const error = (body as { error?: unknown }).error;
    if (typeof error !== 'object' || error === null) return null;
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' ? code : null;
  }

  private requestError(status: number, body: unknown, action: string): VercelRequestError {
    const code =
      status === 401 || status === 403
        ? 'deployment_auth_failed'
        : status === 402
          ? 'deployment_billing_error'
          : status === 429
            ? 'deployment_rate_limited'
            : 'deployment_api_error';

    const detail =
      typeof body === 'object' && body !== null
        ? ((body as { error?: { message?: unknown } }).error?.message ?? null)
        : null;

    const message =
      typeof detail === 'string' && detail.trim()
        ? detail
        : `Vercel could not ${action} (HTTP ${status})`;

    // A wrong team scope answers 403 for every call, which otherwise looks
    // exactly like a dead token.
    const scopeHint =
      (status === 401 || status === 403) && this.teamId
        ? ` — team scope '${this.teamId}' was applied; check VERCEL_TEAM_ID, or unset it`
        : '';

    return new VercelRequestError(code, `${message}${scopeHint}`, status);
  }
}
