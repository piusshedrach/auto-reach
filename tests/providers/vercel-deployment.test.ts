import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigError, parseEnv, type Env } from '../../src/config/env.js';
import {
  VercelDeploymentProvider,
  maybeCreateDeploymentProvider,
  type VercelFetch,
  type VercelResponse,
} from '../../src/providers/deployment/index.js';

interface Call {
  url: string;
  method: string;
  body?: string;
  authorization: string | null;
}

type Reply = { status: number; body?: unknown; location?: string };

interface FakeVercel {
  fetch: VercelFetch;
  calls: Call[];
}

/** A scripted Vercel API: the handler sees each call and returns a reply. */
function fakeVercel(handler: (call: Call, index: number) => Reply): FakeVercel {
  const calls: Call[] = [];

  const fetchImpl: VercelFetch = async (url, init) => {
    const call: Call = {
      url,
      method: init.method,
      body: init.body,
      authorization: init.headers.authorization ?? null,
    };
    calls.push(call);

    const reply = handler(call, calls.length - 1);
    const text = reply.body === undefined ? '' : JSON.stringify(reply.body);
    const response: VercelResponse = {
      ok: reply.status >= 200 && reply.status < 300,
      status: reply.status,
      headers: {
        get: (name) => (name.toLowerCase() === 'location' ? (reply.location ?? null) : null),
      },
      json: async () => (reply.body === undefined ? null : JSON.parse(text)),
      text: async () => text,
    };
    return response;
  };

  return { fetch: fetchImpl, calls };
}

const projectCreate = (status = 200): Reply => ({
  status,
  body: status === 200 ? { id: 'prj_test' } : { error: { code: 'forbidden', message: 'nope' } },
});

describe('Vercel deployment provider', () => {
  let root: string;

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function workspace(): Promise<string> {
    root = await mkdtemp(join(tmpdir(), 'auto-reach-vercel-'));
    await mkdir(join(root, 'website/assets'), { recursive: true });
    await mkdir(join(root, 'website/node_modules'), { recursive: true });
    await writeFile(join(root, 'website/index.html'), '<h1>Acme Dental</h1>');
    await writeFile(join(root, 'website/assets/style.css'), 'body{color:#000}');
    await writeFile(join(root, 'website/build-report.json'), '{"ok":true}');
    await writeFile(join(root, 'website/node_modules/junk.js'), 'junk');
    return root;
  }

  function provider(options: {
    fetch: VercelFetch;
    teamId?: string | null;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
  }): VercelDeploymentProvider {
    return new VercelDeploymentProvider({
      token: 'vercel-token',
      teamId: options.teamId ?? null,
      timeoutMs: 60_000,
      pollIntervalMs: 3_000,
      ...(options.sleep ? { sleep: options.sleep } : { sleep: async () => undefined }),
      ...(options.now ? { now: options.now } : {}),
      fetchImpl: options.fetch,
    });
  }

  const deployInput = (dir: string) => ({
    businessId: 'biz_1',
    taskId: 'task_1',
    workspaceDir: dir,
    projectName: 'site-abc123',
    generationVersion: 1,
  });

  it('uploads the website, polls the build, and returns the preview URL', async () => {
    const dir = await workspace();
    let polls = 0;

    const api = fakeVercel((call) => {
      if (call.method === 'GET' && call.url.startsWith('https://site-')) {
        return { status: 200, body: {} };
      }
      if (call.method === 'PATCH' && call.url.includes('/v9/projects/')) {
        return { status: 200, body: {} };
      }
      if (call.method === 'POST' && call.url.includes('/v10/projects')) return projectCreate();
      if (call.method === 'POST' && call.url.includes('/v13/deployments')) {
        return { status: 200, body: { id: 'dpl_1', url: 'site-abc123-x.vercel.app' } };
      }
      if (call.method === 'GET' && call.url.includes('/v13/deployments/dpl_1')) {
        polls += 1;
        return {
          status: 200,
          body: {
            id: 'dpl_1',
            readyState: polls === 1 ? 'BUILDING' : 'READY',
            url: 'site-abc123-x.vercel.app',
          },
        };
      }
      return { status: 404, body: { error: { code: 'not_found', message: 'unexpected' } } };
    });

    const result = await provider({ fetch: api.fetch, teamId: 'team_9' }).deploy(
      deployInput(dir),
    );

    expect(result.status).toBe('deployed');
    expect(result.url).toBe('https://site-abc123-x.vercel.app/');
    expect(result.externalDeploymentId).toBe('dpl_1');
    expect(result.simulated).toBe(false);

    // Every API request is scoped to the team and carries the bearer token.
    for (const call of api.calls.filter((c) => c.url.startsWith('https://api.vercel.com'))) {
      expect(call.url).toContain('teamId=team_9');
      expect(call.authorization).toBe('Bearer vercel-token');
    }

    // The public check is anonymous: the token is never sent to the deployed site.
    const publicCheck = api.calls.find((c) => c.url.startsWith('https://site-'));
    expect(publicCheck?.authorization).toBeNull();

    // Vercel Authentication would hide the site behind a login page.
    const protection = api.calls.find(
      (c) => c.method === 'PATCH' && c.url.includes('/v9/projects/site-abc123'),
    );
    expect(protection).toBeDefined();
    expect(JSON.parse(protection!.body ?? '{}')).toEqual({ ssoProtection: null });

    const createDeployment = api.calls.find((c) => c.url.includes('/v13/deployments'));
    expect(createDeployment).toBeDefined();
    const payload = JSON.parse(createDeployment!.body ?? '{}') as {
      name: string;
      target?: string;
      files: Array<{ file: string; data: string; encoding?: string }>;
    };

    expect(payload.name).toBe('site-abc123');
    expect(payload.target).toBeUndefined();

    const names = payload.files.map((f) => f.file).sort();
    expect(names).toEqual(['assets/style.css', 'index.html']);
    // The validation report is internal state, not part of the published site.
    expect(names).not.toContain('build-report.json');

    // Without the encoding flag Vercel publishes the base64 text itself.
    for (const file of payload.files) expect(file.encoding).toBe('base64');

    const index = payload.files.find((f) => f.file === 'index.html')!;
    expect(Buffer.from(index.data, 'base64').toString('utf8')).toContain('Acme Dental');
  });

  it('reuses an existing project instead of failing on a 409', async () => {
    const dir = await workspace();

    const api = fakeVercel((call) => {
      if (call.method === 'POST' && call.url.includes('/v10/projects')) return projectCreate(409);
      if (call.method === 'POST' && call.url.includes('/v13/deployments')) {
        return { status: 200, body: { id: 'dpl_2' } };
      }
      return {
        status: 200,
        body: { id: 'dpl_2', readyState: 'READY', url: 'site-abc123.vercel.app' },
      };
    });

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(dir));
    expect(result.status).toBe('deployed');
  });

  it('fails the deployment when Vercel reports a failed build', async () => {
    const dir = await workspace();

    const api = fakeVercel((call) => {
      if (call.url.includes('/v10/projects')) return projectCreate();
      if (call.method === 'POST') return { status: 200, body: { id: 'dpl_3' } };
      return {
        status: 200,
        body: { id: 'dpl_3', readyState: 'ERROR', errorMessage: 'Build failed: bad html' },
      };
    });

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(dir));

    expect(result.status).toBe('failed');
    expect(result.url).toBeNull();
    expect(result.externalDeploymentId).toBe('dpl_3');
    expect(result.error).toEqual({
      code: 'deployment_build_failed',
      message: 'Build failed: bad html',
    });
  });

  it('rejects a deployment URL that is not on an allowed host', async () => {
    const dir = await workspace();

    const api = fakeVercel((call) => {
      if (call.url.includes('/v10/projects')) return projectCreate();
      if (call.method === 'POST') return { status: 200, body: { id: 'dpl_4' } };
      return {
        status: 200,
        body: { id: 'dpl_4', readyState: 'READY', url: 'https://lookalike.example.com' },
      };
    });

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(dir));

    expect(result.status).toBe('failed');
    expect(result.url).toBeNull();
    expect(result.error?.code).toBe('deployment_url_invalid');
  });

  it('fails when the URL still redirects to the Vercel login wall', async () => {
    const dir = await workspace();

    const api = fakeVercel((call) => {
      if (call.url.startsWith('https://site-')) {
        return {
          status: 302,
          location: 'https://vercel.com/sso-api?url=https%3A%2F%2Fsite-abc123.vercel.app%2F',
        };
      }
      if (call.method === 'PATCH') return { status: 200, body: {} };
      if (call.url.includes('/v10/projects')) return projectCreate();
      if (call.method === 'POST') return { status: 200, body: { id: 'dpl_7' } };
      return {
        status: 200,
        body: { id: 'dpl_7', readyState: 'READY', url: 'site-abc123.vercel.app' },
      };
    });

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(dir));

    expect(result.status).toBe('failed');
    expect(result.url).toBeNull();
    expect(result.externalDeploymentId).toBe('dpl_7');
    expect(result.error?.code).toBe('deployment_not_public');
    // A login wall never resolves, so the check must not retry it.
    expect(api.calls.filter((c) => c.url.startsWith('https://site-'))).toHaveLength(1);
  });

  it('retries while the new deployment URL is still propagating', async () => {
    const dir = await workspace();
    let siteFetches = 0;

    const api = fakeVercel((call) => {
      if (call.url.startsWith('https://site-')) {
        siteFetches += 1;
        return siteFetches === 1 ? { status: 404 } : { status: 200 };
      }
      if (call.method === 'PATCH') return { status: 200, body: {} };
      if (call.url.includes('/v10/projects')) return projectCreate();
      if (call.method === 'POST') return { status: 200, body: { id: 'dpl_8' } };
      return {
        status: 200,
        body: { id: 'dpl_8', readyState: 'READY', url: 'site-abc123.vercel.app' },
      };
    });

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(dir));

    expect(result.status).toBe('deployed');
    expect(siteFetches).toBe(2);
  });

  it('times out a build, cancels it, and returns no URL', async () => {
    const dir = await workspace();
    let clock = 0;

    const api = fakeVercel((call) => {
      if (call.method === 'PATCH') return { status: 200, body: {} };
      if (call.url.includes('/v10/projects')) return projectCreate();
      if (call.method === 'POST') return { status: 200, body: { id: 'dpl_5' } };
      return { status: 200, body: { id: 'dpl_5', readyState: 'BUILDING' } };
    });

    const result = await provider({
      fetch: api.fetch,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
    }).deploy(deployInput(dir));

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('deployment_timeout');
    expect(api.calls.some((c) => c.method === 'PATCH' && c.url.includes('/cancel'))).toBe(true);
  });

  it('does not call Vercel when the website workspace is missing', async () => {
    root = await mkdtemp(join(tmpdir(), 'auto-reach-vercel-'));
    const api = fakeVercel(() => ({ status: 200, body: {} }));

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(root));

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('deployment_source_missing');
    expect(api.calls).toHaveLength(0);
  });

  it('reports an authentication failure without deploying', async () => {
    const dir = await workspace();
    const api = fakeVercel(() => projectCreate(403));

    const result = await provider({ fetch: api.fetch }).deploy(deployInput(dir));

    expect(result.status).toBe('failed');
    expect(result.error?.code).toBe('deployment_auth_failed');
  });

  it('names the team scope when a team-scoped token is denied', async () => {
    const dir = await workspace();
    const api = fakeVercel(() => projectCreate(403));

    const result = await provider({ fetch: api.fetch, teamId: 'team_wrong' }).deploy(
      deployInput(dir),
    );

    expect(result.error?.code).toBe('deployment_auth_failed');
    expect(result.error?.message).toContain('team_wrong');
  });

  it('maps a READY deployment from getStatus', async () => {
    const api = fakeVercel(() => ({
      status: 200,
      body: { id: 'dpl_6', readyState: 'READY', url: 'site-abc123.vercel.app' },
    }));

    const status = await provider({ fetch: api.fetch }).getStatus('dpl_6');

    expect(status).toEqual({
      provider: 'vercel',
      externalDeploymentId: 'dpl_6',
      state: 'deployed',
      url: 'https://site-abc123.vercel.app/',
      error: null,
    });
  });
});

describe('deployment provider configuration', () => {
  const base = parseEnv({});

  const config = (overrides: Partial<Env>): Env => ({ ...base, ...overrides });

  it('returns undefined when no provider is configured', () => {
    expect(maybeCreateDeploymentProvider(base)).toBeUndefined();
  });

  it('refuses to build Vercel without a token', () => {
    const env = config({ DEPLOYMENT_PROVIDER: 'vercel' });
    expect(() => maybeCreateDeploymentProvider(env)).toThrow(ConfigError);
    expect(() => maybeCreateDeploymentProvider(env)).toThrow(/VERCEL_TOKEN/);
  });

  it('builds the Vercel adapter from validated config', () => {
    const provider = maybeCreateDeploymentProvider(
      config({ DEPLOYMENT_PROVIDER: 'vercel', VERCEL_TOKEN: 'token' }),
    );

    expect(provider?.meta).toEqual({ name: 'vercel', mode: 'production', simulated: false });
  });

  it('rejects an unknown provider name at parse time', () => {
    expect(() => parseEnv({ DEPLOYMENT_PROVIDER: 'netlify' })).toThrow(ConfigError);
  });

  it('never puts the token in adapter metadata', () => {
    const provider = maybeCreateDeploymentProvider(
      config({ DEPLOYMENT_PROVIDER: 'vercel', VERCEL_TOKEN: 'super-secret' }),
    );

    expect(JSON.stringify(provider?.meta)).not.toContain('super-secret');
  });
});
