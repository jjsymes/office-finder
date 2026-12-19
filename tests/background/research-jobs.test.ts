import { createResearchController, JOBS_STORAGE_KEY } from '../../src/background/research-jobs';
import { createSettingsStore } from '../../src/background/storage';
import { MIN_PBKDF2_ITERATIONS } from '../../src/core/vault-crypto';
import { AI_PROVIDERS } from '../../src/shared/providers';
import { createFakeStorageArea } from '../helpers/fake-storage-area';

const fields = { company: 'Acme', location: 'London, UK', clue: 'Near Paddington' };
const query = { ...fields, provider: 'openai' as const };
const office = {
  name: 'Acme London',
  address: '2 Kingdom Street, London W2 6BD',
  evidence: 'Verified on employer page; role placement is unconfirmed.',
  sourceUrl: 'https://acme.example/offices',
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function openAiResponse(offices = [office], sources = [office.sourceUrl]): Response {
  return Response.json({
    status: 'completed',
    output: [
      {
        type: 'web_search_call',
        status: 'completed',
        action: { type: 'search', sources: sources.map((url) => ({ type: 'url', url })) },
      },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify({ offices }) }] },
    ],
  });
}

function setup(options: {
  keys?: Record<string, string>;
  grantedOrigins?: string[];
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  stalePendingMs?: number;
  jobTtlMs?: number;
} = {}) {
  const local = createFakeStorageArea(options.keys ?? { [AI_PROVIDERS.openai.storageKey]: 'test-openai' });
  const session = createFakeStorageArea();
  const granted = new Set(options.grantedOrigins ?? Object.values(AI_PROVIDERS).map((provider) => provider.origin));
  const settings = createSettingsStore(local);
  const controller = createResearchController({
    settings,
    sessionStorage: session,
    hasOriginPermission: async (origin) => granted.has(origin),
    fetchImpl: options.fetchImpl ?? (async () => openAiResponse()),
    now: options.now,
    timeoutMs: options.timeoutMs,
    stalePendingMs: options.stalePendingMs,
    jobTtlMs: options.jobTtlMs,
  });
  return { controller, local, session, settings, granted };
}

describe('createResearchController', () => {
  it('returns a Settings error without calling the network when the key or host permission is missing', async () => {
    const fetchMock = jest.fn(async () => openAiResponse());
    const { controller } = setup({
      keys: { [AI_PROVIDERS.openai.storageKey]: 'only-openai' },
      grantedOrigins: [AI_PROVIDERS.openai.origin],
      fetchImpl: fetchMock,
    });

    await expect(controller.start({ ...fields, provider: 'anthropic' })).resolves.toEqual({
      status: 'error',
      message: 'Add your Anthropic API key in Settings to use AI research.',
    });
    await expect(controller.start({ ...fields, provider: 'gemini' })).resolves.toEqual({
      status: 'error',
      message: 'Add your Google Gemini API key in Settings to use AI research.',
    });

    const withoutPermission = setup({
      keys: { [AI_PROVIDERS.openai.storageKey]: 'only-openai' },
      grantedOrigins: [],
      fetchImpl: fetchMock,
    });
    await expect(withoutPermission.controller.start(query)).resolves.toEqual({
      status: 'error',
      message: 'Add your OpenAI API key in Settings to use AI research.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid queries and identifiers without making a network request', async () => {
    const fetchMock = jest.fn(async () => openAiResponse());
    const { controller } = setup({ fetchImpl: fetchMock });

    for (const invalid of [
      null,
      {},
      { ...query, company: '   ' },
      { ...query, company: 'x'.repeat(121) },
      { ...query, location: '' },
      { ...query, location: 'x'.repeat(161) },
      { ...query, clue: 'x'.repeat(501) },
      { ...query, provider: 'unknown' },
      { ...query, provider: 'constructor' },
    ]) {
      expect((await controller.start(invalid)).status).toBe('error');
    }
    expect((await controller.start(query, 'not-a-uuid')).status).toBe('error');
    expect((await controller.getStatus('missing')).status).toBe('error');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('deduplicates identical in-flight queries and honours idempotent requestId without extra calls', async () => {
    let release!: (response: Response) => void;
    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const { controller } = setup({ fetchImpl: fetchMock });
    const requestId = '010705af-e5ae-4120-815c-6d3832882f58';

    const started = await controller.start(query, requestId);
    expect(started).toEqual({ status: 'pending', id: requestId });
    await expect(controller.getStatus(requestId)).resolves.toEqual({ status: 'pending' });

    // Same query while in-flight reuses the existing pending job.
    await expect(controller.start(query)).resolves.toEqual({ status: 'pending', id: requestId });
    // Same requestId reuses the existing job.
    await expect(controller.start(query, requestId)).resolves.toEqual({ status: 'pending', id: requestId });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    release(openAiResponse([office]));
    await flush();

    const expected = { status: 'complete', answer: { kind: 'offices', offices: [office] } };
    await expect(controller.getStatus(requestId)).resolves.toEqual(expected);
    // Re-submitting the same completed requestId does not trigger another paid call.
    await expect(controller.start(query, requestId)).resolves.toEqual({ status: 'pending', id: requestId });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('bounds concurrent active jobs to 2 and releases capacity on completion', async () => {
    const pending: Array<(response: Response) => void> = [];
    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          pending.push(resolve);
        }),
    );
    const { controller } = setup({ fetchImpl: fetchMock });

    const first = await controller.start(query);
    const second = await controller.start({ ...query, location: 'Berlin' });
    expect(first.status).toBe('pending');
    expect(second.status).toBe('pending');

    const thirdQuery = { ...query, location: 'Amsterdam' };
    expect((await controller.start(thirdQuery)).status).toBe('error');
    expect(pending).toHaveLength(2);

    pending[0]!(openAiResponse([]));
    await flush();

    const third = await controller.start(thirdQuery);
    expect(third.status).toBe('pending');
    pending[1]!(openAiResponse([]));
    pending[2]!(openAiResponse([]));
    await flush();
  });

  it('persists results in session storage across separate controller instances (service worker restart)', async () => {
    const fetchMock = jest.fn(async () => openAiResponse([office]));
    const { controller, session, settings } = setup({ fetchImpl: fetchMock });

    const started = await controller.start(query);
    expect(started.status).toBe('pending');
    if (started.status !== 'pending') return;
    await flush();

    const restartedController = createResearchController({
      settings,
      sessionStorage: session,
      hasOriginPermission: async () => true,
      fetchImpl: jest.fn(async () => {
        throw new Error('should not be called after restart');
      }),
    });

    await expect(restartedController.getStatus(started.id)).resolves.toEqual({
      status: 'complete',
      answer: { kind: 'offices', offices: [office] },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('marks stale pending jobs as timed out when the service worker stops before completion', async () => {
    let clock = 1_000;
    let release!: (response: Response) => void;
    const { controller, session, settings } = setup({
      now: () => clock,
      fetchImpl: () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    });

    const started = await controller.start(query);
    if (started.status !== 'pending') throw new Error('expected pending');

    clock += 91_000;
    const restarted = createResearchController({
      settings,
      sessionStorage: session,
      hasOriginPermission: async () => true,
      now: () => clock,
    });
    await expect(restarted.getStatus(started.id)).resolves.toEqual({
      status: 'error',
      message: 'AI research timed out.',
    });

    // Clean up unresolved fetch mock timer.
    release(openAiResponse([]));
    await flush();
  });

  it('caps stored jobs at 50 and prunes jobs older than 15 minutes', async () => {
    let clock = 10_000;
    const { controller, session } = setup({
      now: () => clock,
      fetchImpl: async () => openAiResponse([]),
    });

    let firstId = '';
    for (let i = 0; i < 55; i++) {
      clock += 100;
      const started = await controller.start({ ...query, location: `City ${i}` });
      if (started.status !== 'pending') throw new Error('expected pending');
      if (i === 0) firstId = started.id;
      await flush();
    }

    const stored = session.items.get(JOBS_STORAGE_KEY) as Record<string, unknown>;
    expect(Object.keys(stored)).toHaveLength(50);
    expect((await controller.getStatus(firstId)).status).toBe('error');

    // Advance past 15 minutes TTL: remaining jobs expire.
    clock += 16 * 60_000;
    const remainingIds = Object.keys(stored);
    expect((await controller.getStatus(remainingIds[0]!)).status).toBe('error');
  });

  it('sanitizes upstream error responses, never leaks keys or bodies, and never falls back across providers', async () => {
    const calls: Array<[string, string[]]> = [];
    const { controller } = setup({
      keys: {
        [AI_PROVIDERS.openai.storageKey]: 'secret-openai',
        [AI_PROVIDERS.anthropic.storageKey]: 'secret-anthropic',
        [AI_PROVIDERS.gemini.storageKey]: 'secret-gemini',
      },
      fetchImpl: async (input, init = {}) => {
        const headers = init.headers as Record<string, string>;
        calls.push([new URL(String(input)).hostname, Object.values(headers).filter((value) => value.includes('secret-'))]);
        return new Response('sensitive body secret-openai', { status: 403 });
      },
    });

    for (const [provider, label] of [
      ['gemini', 'Google Gemini'],
      ['anthropic', 'Anthropic'],
      ['openai', 'OpenAI'],
    ] as const) {
      const started = await controller.start({ ...fields, provider });
      if (started.status !== 'pending') throw new Error('expected pending');
      await flush();
      const status = await controller.getStatus(started.id);
      expect(status).toEqual({ status: 'error', message: `Check your ${label} API key in Settings.` });
    }
    expect(calls).toEqual([
      ['generativelanguage.googleapis.com', ['secret-gemini']],
      ['api.anthropic.com', ['secret-anthropic']],
      ['api.openai.com', ['Bearer secret-openai']],
    ]);

    const rateLimited = setup({ fetchImpl: async () => new Response('quota details', { status: 429 }) });
    const rl = await rateLimited.controller.start(query);
    if (rl.status !== 'pending') throw new Error('expected pending');
    await flush();
    await expect(rateLimited.controller.getStatus(rl.id)).resolves.toEqual({
      status: 'error',
      message: 'OpenAI reached a usage limit. Check your quota or try again later.',
    });

    const timedOut = setup({
      timeoutMs: 15,
      fetchImpl: (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    });
    const to = await timedOut.controller.start(query);
    if (to.status !== 'pending') throw new Error('expected pending');
    await new Promise((resolve) => setTimeout(resolve, 40));
    await expect(timedOut.controller.getStatus(to.id)).resolves.toEqual({
      status: 'error',
      message: 'AI research timed out.',
    });
  });

  it('serializes concurrent start calls so identical queries dedupe and distinct queries obey the active limit', async () => {
    const releases: Array<(response: Response) => void> = [];
    const fetchMock = jest.fn(
      () =>
        new Promise<Response>((resolve) => {
          releases.push(resolve);
        }),
    );
    const { controller } = setup({ fetchImpl: fetchMock });

    const [a, b] = await Promise.all([controller.start(query), controller.start(query)]);
    expect(a.status).toBe('pending');
    expect(b).toEqual(a);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [c, d] = await Promise.all([
      controller.start({ ...query, location: 'Berlin' }),
      controller.start({ ...query, location: 'Paris' }),
    ]);
    expect([c.status, d.status].sort()).toEqual(['error', 'pending']);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    for (const release of releases) release(openAiResponse([]));
    await flush();
  });

  it('reuses an errored requestId without refetching, while allowing a fresh unkeyed repeat after completion', async () => {
    const fetchMock = jest
      .fn<Promise<Response>, Parameters<typeof fetch>>()
      .mockResolvedValueOnce(new Response('bad key', { status: 401 }))
      .mockResolvedValueOnce(openAiResponse([office]))
      .mockResolvedValueOnce(openAiResponse([office]));
    const { controller } = setup({ fetchImpl: fetchMock });
    const failedRequestId = '11111111-2222-4333-8444-555555555555';

    const errored = await controller.start(query, failedRequestId);
    expect(errored).toEqual({ status: 'pending', id: failedRequestId });
    await flush();
    expect((await controller.getStatus(failedRequestId)).status).toBe('error');

    await expect(controller.start(query, failedRequestId)).resolves.toEqual({ status: 'pending', id: failedRequestId });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const firstDone = await controller.start(query);
    expect(firstDone.status).toBe('pending');
    await flush();

    const secondDone = await controller.start(query);
    expect(secondDone.status).toBe('pending');
    if (firstDone.status === 'pending' && secondDone.status === 'pending') {
      expect(secondDone.id).not.toBe(firstDone.id);
    }
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('returns a vault-locked error without fetching when the passphrase vault is locked', async () => {
    const local = createFakeStorageArea({ [AI_PROVIDERS.openai.storageKey]: 'secret-openai' });
    const session = createFakeStorageArea();
    const settings = createSettingsStore(local, session, { pbkdf2Iterations: MIN_PBKDF2_ITERATIONS });
    await settings.enableVault('strong-passphrase', 60);
    await settings.lockVault();

    const fetchMock = jest.fn(async () => openAiResponse([office]));
    const controller = createResearchController({
      settings,
      sessionStorage: session,
      hasOriginPermission: async () => true,
      fetchImpl: fetchMock,
    });

    await expect(controller.start(query)).resolves.toEqual({
      status: 'error',
      message: 'Unlock your API key vault to use AI research.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
