import { AI_PROVIDERS, isProvider, type Provider } from '../shared/providers.js';
import { isRecord } from '../sources/json.js';
import { searchWithProvider } from '../sources/research/index.js';
import { ResearchHttpError } from '../sources/research/request.js';
import type { Answer, ResearchInput } from '../sources/research/types.js';
import type { SettingsStore, StorageAreaLike } from './storage.js';

export const JOBS_STORAGE_KEY = 'research:jobs';

const JOB_TTL_MS = 15 * 60_000;
const REQUEST_TIMEOUT_MS = 75_000;
const STALE_PENDING_MS = 90_000;
const MAX_ACTIVE_JOBS = 2;
const MAX_STORED_JOBS = 50;
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type StartResearchResponse =
  | { status: 'pending'; id: string }
  | { status: 'error'; message: string };

export type ResearchStatusResponse =
  | { status: 'pending' }
  | { status: 'complete'; answer: Answer }
  | { status: 'error'; message: string };

type StoredJob =
  | { status: 'pending'; key: string; createdAt: number; updatedAt: number }
  | { status: 'complete'; key: string; answer: Answer; createdAt: number; updatedAt: number }
  | { status: 'error'; key: string; message: string; createdAt: number; updatedAt: number };

export interface ResearchControllerDeps {
  settings: SettingsStore;
  sessionStorage: StorageAreaLike;
  hasOriginPermission: (origin: string) => Promise<boolean>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  randomUUID?: () => string;
  timeoutMs?: number;
  stalePendingMs?: number;
  jobTtlMs?: number;
}

export interface ResearchController {
  start(rawQuery: unknown, rawRequestId?: unknown): Promise<StartResearchResponse>;
  getStatus(rawId: unknown): Promise<ResearchStatusResponse>;
}

type ParsedRequest =
  | { ok: true; input: ResearchInput; provider: Provider; requestId?: string }
  | { ok: false; message: string };

function parseRequest(rawQuery: unknown, rawRequestId: unknown): ParsedRequest {
  if (!isRecord(rawQuery)) return { ok: false, message: 'Check the company, location, and optional clue.' };
  const { company, location, clue, provider } = rawQuery;
  if (typeof company !== 'string' || !company.trim() || company.length > 120) {
    return { ok: false, message: 'Check the company, location, and optional clue.' };
  }
  if (typeof location !== 'string' || !location.trim() || location.length > 160) {
    return { ok: false, message: 'Check the company, location, and optional clue.' };
  }
  if (typeof clue !== 'string' || clue.length > 500) {
    return { ok: false, message: 'Check the company, location, and optional clue.' };
  }
  if (!isProvider(provider)) {
    return { ok: false, message: 'Select OpenAI, Anthropic, or Gemini.' };
  }
  if (rawRequestId !== undefined && (typeof rawRequestId !== 'string' || !UUID_V4.test(rawRequestId))) {
    return { ok: false, message: 'Invalid research identifier.' };
  }
  return {
    ok: true,
    input: { company: company.trim(), location: location.trim(), clue: clue.trim() },
    provider,
    requestId: rawRequestId,
  };
}

function isStoredJob(value: unknown): value is StoredJob {
  if (!isRecord(value)) return false;
  if (typeof value.key !== 'string' || typeof value.createdAt !== 'number' || typeof value.updatedAt !== 'number') {
    return false;
  }
  if (value.status === 'pending') return true;
  if (value.status === 'error') return typeof value.message === 'string';
  if (value.status === 'complete') return isRecord(value.answer);
  return false;
}

function readStoredJobs(raw: unknown): Record<string, StoredJob> {
  if (!isRecord(raw)) return {};
  const result: Record<string, StoredJob> = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (isStoredJob(entry)) result[id] = entry;
  }
  return result;
}

function maintainJobs(
  jobs: Record<string, StoredJob>,
  currentTime: number,
  jobTtlMs: number,
  stalePendingMs: number,
): boolean {
  let dirty = false;
  for (const [id, job] of Object.entries(jobs)) {
    if (currentTime - job.updatedAt > jobTtlMs) {
      delete jobs[id];
      dirty = true;
      continue;
    }
    if (job.status === 'pending' && currentTime - job.createdAt > stalePendingMs) {
      jobs[id] = {
        status: 'error',
        key: job.key,
        message: 'AI research timed out.',
        createdAt: job.createdAt,
        updatedAt: currentTime,
      };
      dirty = true;
    }
  }
  return dirty;
}

function evictToCapacity(jobs: Record<string, StoredJob>): boolean {
  while (Object.keys(jobs).length >= MAX_STORED_JOBS) {
    let oldestId: string | null = null;
    let oldestTime = Infinity;
    for (const [id, job] of Object.entries(jobs)) {
      if (job.status !== 'pending' && job.updatedAt < oldestTime) {
        oldestId = id;
        oldestTime = job.updatedAt;
      }
    }
    if (!oldestId) return false;
    delete jobs[oldestId];
  }
  return true;
}

function errorMessageFor(provider: Provider, signal: AbortSignal, error: unknown): string {
  const label = AI_PROVIDERS[provider].label;
  if (signal.aborted) return 'AI research timed out.';
  const status = error instanceof ResearchHttpError ? error.status : undefined;
  if (status === 401 || status === 403) return `Check your ${label} API key in Settings.`;
  if (status === 429) return `${label} reached a usage limit. Check your quota or try again later.`;
  return `Could not get a sourced answer from ${label}. Check API access and try again later.`;
}

export function createResearchController(deps: ResearchControllerDeps): ResearchController {
  const fetchImpl = deps.fetchImpl ?? ((input, init) => fetch(input, init));
  const now = deps.now ?? (() => Date.now());
  const randomUUID = deps.randomUUID ?? (() => crypto.randomUUID());
  const timeoutMs = deps.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const stalePendingMs = deps.stalePendingMs ?? STALE_PENDING_MS;
  const jobTtlMs = deps.jobTtlMs ?? JOB_TTL_MS;

  let lock: Promise<unknown> = Promise.resolve();

  function serialized<T>(task: (jobs: Record<string, StoredJob>) => { result: T; dirty: boolean }): Promise<T> {
    const run = async (): Promise<T> => {
      const stored = await deps.sessionStorage.get(JOBS_STORAGE_KEY);
      const jobs = readStoredJobs(stored[JOBS_STORAGE_KEY]);
      const maintained = maintainJobs(jobs, now(), jobTtlMs, stalePendingMs);
      const { result, dirty } = task(jobs);
      if (maintained || dirty) {
        await deps.sessionStorage.set({ [JOBS_STORAGE_KEY]: jobs });
      }
      return result;
    };
    const next = lock.then(run, run);
    lock = next.catch(() => {});
    return next;
  }

  async function runJob(
    id: string,
    dedupeKey: string,
    createdAt: number,
    provider: Provider,
    input: ResearchInput,
    apiKey: string,
  ): Promise<void> {
    const signal = AbortSignal.timeout(timeoutMs);
    let outcome: StoredJob;
    try {
      const answer = await searchWithProvider(provider, { query: input, apiKey, fetchImpl, signal });
      outcome = { status: 'complete', key: dedupeKey, answer, createdAt, updatedAt: now() };
    } catch (error) {
      outcome = {
        status: 'error',
        key: dedupeKey,
        message: errorMessageFor(provider, signal, error),
        createdAt,
        updatedAt: now(),
      };
    }
    await serialized((jobs) => {
      jobs[id] = outcome;
      return { result: undefined, dirty: true };
    });
  }

  return {
    async start(rawQuery, rawRequestId) {
      const parsed = parseRequest(rawQuery, rawRequestId);
      if (!parsed.ok) return { status: 'error', message: parsed.message };

      const providerInfo = AI_PROVIDERS[parsed.provider];
      if (await deps.settings.isVaultLocked()) {
        return {
          status: 'error',
          message: 'Unlock your API key vault to use AI research.',
        };
      }
      const apiKey = await deps.settings.providerApiKey(parsed.provider);
      const permitted = apiKey ? await deps.hasOriginPermission(providerInfo.origin) : false;
      if (!apiKey || !permitted) {
        return {
          status: 'error',
          message: `Add your ${providerInfo.label} API key in Settings to use AI research.`,
        };
      }

      const dedupeKey = JSON.stringify([parsed.provider, parsed.input]);
      const reservation = await serialized<
        { kind: 'reuse'; id: string } | { kind: 'full' } | { kind: 'started'; id: string; createdAt: number }
      >((jobs) => {
        if (parsed.requestId && Object.hasOwn(jobs, parsed.requestId)) {
          return { result: { kind: 'reuse', id: parsed.requestId }, dirty: false };
        }
        for (const [existingId, job] of Object.entries(jobs)) {
          if (job.status === 'pending' && job.key === dedupeKey) {
            return { result: { kind: 'reuse', id: existingId }, dirty: false };
          }
        }
        const activeCount = Object.values(jobs).filter((job) => job.status === 'pending').length;
        if (activeCount >= MAX_ACTIVE_JOBS || !evictToCapacity(jobs)) {
          return { result: { kind: 'full' }, dirty: false };
        }
        const id = parsed.requestId ?? randomUUID();
        const createdAt = now();
        jobs[id] = { status: 'pending', key: dedupeKey, createdAt, updatedAt: createdAt };
        return { result: { kind: 'started', id, createdAt }, dirty: true };
      });

      if (reservation.kind === 'full') {
        return { status: 'error', message: 'The research queue is full. Try again later.' };
      }
      if (reservation.kind === 'started') {
        void runJob(reservation.id, dedupeKey, reservation.createdAt, parsed.provider, parsed.input, apiKey);
      }
      return { status: 'pending', id: reservation.id };
    },

    async getStatus(rawId) {
      if (typeof rawId !== 'string' || !rawId.trim()) {
        return { status: 'error', message: 'This research expired. Start a new check to search again.' };
      }
      return serialized<ResearchStatusResponse>((jobs) => {
        const job = jobs[rawId];
        if (!job) {
          return {
            result: { status: 'error', message: 'This research expired. Start a new check to search again.' },
            dirty: false,
          };
        }
        if (job.status === 'pending') return { result: { status: 'pending' }, dirty: false };
        if (job.status === 'complete') return { result: { status: 'complete', answer: job.answer }, dirty: false };
        return { result: { status: 'error', message: job.message }, dirty: false };
      });
    },
  };
}
