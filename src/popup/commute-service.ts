import type { SettingsStore } from '../background/storage.js';
import {
  applyCommuteMode,
  commuteEstimateKey,
  destinationCacheKey,
  inferTimezoneFromAddresses,
  MAX_COMMUTE_OFFICES,
  MAX_COMMUTE_ORIGINS,
  nextTuesdayNineAmUtc,
  normaliseCommuteModes,
  originCacheKey,
  toRoutesApiMode,
  type BaseRouteResult,
  type CommuteEstimate,
  type CommuteOrigin,
  type RoutesApiMode,
} from '../core/commute.js';
import { ROUTES_ORIGIN } from '../shared/permissions.js';
import { isRecord } from '../sources/json.js';
import { computeFastestBikeRoute, computeRouteMatrix, type RouteDestination } from '../sources/routes.js';

export type CommuteLookupResult =
  | { status: 'unconfigured' }
  | { status: 'locked'; origins: CommuteOrigin[] }
  | { status: 'needs-setup'; origins: CommuteOrigin[] }
  | { status: 'ok'; origins: CommuteOrigin[]; estimates: Record<string, CommuteEstimate> }
  | { status: 'error'; origins: CommuteOrigin[]; message: string };

const COMMUTE_CACHE_KEY = 'commute:cache:v2';
const MAX_COMMUTE_CACHE_ENTRIES = 250;
const REQUEST_TIMEOUT_MS = 12_000;

export async function fetchOriginCommutes(
  settings: SettingsStore,
  destinations: readonly RouteDestination[],
  rawOrigins: readonly CommuteOrigin[],
): Promise<CommuteLookupResult> {
  const origins = rawOrigins.slice(0, MAX_COMMUTE_ORIGINS).map((origin) => ({
    ...origin,
    modes: normaliseCommuteModes(origin.modes),
  }));
  if (origins.length === 0) return { status: 'unconfigured' };
  if (await settings.isVaultLocked()) return { status: 'locked', origins };

  const apiKey = await settings.placesApiKey();
  const permitted = apiKey ? await chrome.permissions.contains({ origins: [ROUTES_ORIGIN] }) : false;
  if (!apiKey || !permitted) return { status: 'needs-setup', origins };

  const cappedDestinations = destinations.slice(0, MAX_COMMUTE_OFFICES);
  const cache = await readCommuteCache();
  let cacheDirty = false;

  try {
    for (const [apiMode, modeOrigins] of groupOriginsByApiMode(origins)) {
      const updated =
        apiMode === 'bike'
          ? await populateMissingBikeRoutes(modeOrigins, cappedDestinations, apiKey, cache)
          : await populateMissingMatrixRoutes(modeOrigins, cappedDestinations, apiMode, apiKey, cache);
      if (updated) cacheDirty = true;
    }
    if (cacheDirty) await writeCommuteCache(cache);
  } catch {
    if (cacheDirty) await writeCommuteCache(cache);
    return {
      status: 'error',
      origins,
      message: 'Could not load travel times. Check Routes API access and key restrictions in Settings.',
    };
  }

  return {
    status: 'ok',
    origins,
    estimates: buildEstimatesMap(origins, cappedDestinations, cache),
  };
}

function groupOriginsByApiMode(origins: readonly CommuteOrigin[]): Map<RoutesApiMode, CommuteOrigin[]> {
  const grouped = new Map<RoutesApiMode, CommuteOrigin[]>();
  for (const origin of origins) {
    const seen = new Set<RoutesApiMode>();
    for (const mode of origin.modes) {
      const apiMode = toRoutesApiMode(mode);
      if (seen.has(apiMode)) continue;
      seen.add(apiMode);
      const list = grouped.get(apiMode) ?? [];
      list.push(origin);
      grouped.set(apiMode, list);
    }
  }
  return grouped;
}

function routeCacheKey(origin: CommuteOrigin, apiMode: RoutesApiMode, dest: RouteDestination): string {
  return `${originCacheKey(origin)}|${apiMode}|${destinationCacheKey(dest.address, dest.placeId)}`;
}

async function populateMissingBikeRoutes(
  origins: readonly CommuteOrigin[],
  destinations: readonly RouteDestination[],
  apiKey: string,
  cache: Record<string, BaseRouteResult>,
): Promise<boolean> {
  const missing: Array<{ origin: CommuteOrigin; dest: RouteDestination; key: string }> = [];
  for (const origin of origins) {
    for (const dest of destinations) {
      const key = routeCacheKey(origin, 'bike', dest);
      if (!cache[key]) missing.push({ origin, dest, key });
    }
  }
  if (missing.length === 0) return false;

  const results = await Promise.all(
    missing.map((pair) =>
      computeFastestBikeRoute(pair.origin, pair.dest, apiKey, async (url, init) => {
        const response = await fetchRoute(url, init);
        return response.json();
      }),
    ),
  );
  for (let index = 0; index < missing.length; index += 1) {
    const pair = missing[index];
    if (pair) cache[pair.key] = results[index] ?? { status: 'unavailable' };
  }
  return true;
}

async function populateMissingMatrixRoutes(
  origins: readonly CommuteOrigin[],
  destinations: readonly RouteDestination[],
  apiMode: Exclude<RoutesApiMode, 'bike'>,
  apiKey: string,
  cache: Record<string, BaseRouteResult>,
): Promise<boolean> {
  const missingOrigins: CommuteOrigin[] = [];
  const seenOrigins = new Set<string>();
  const missingDestinations: RouteDestination[] = [];
  const seenDestinations = new Set<string>();

  for (const origin of origins) {
    for (const dest of destinations) {
      if (cache[routeCacheKey(origin, apiMode, dest)]) continue;
      const origKey = originCacheKey(origin);
      const destKey = destinationCacheKey(dest.address, dest.placeId);
      if (!seenOrigins.has(origKey)) {
        seenOrigins.add(origKey);
        missingOrigins.push(origin);
      }
      if (!seenDestinations.has(destKey)) {
        seenDestinations.add(destKey);
        missingDestinations.push(dest);
      }
    }
  }
  if (missingOrigins.length === 0 || missingDestinations.length === 0) return false;

  const departureTime =
    apiMode === 'train' || apiMode === 'bus'
      ? nextTuesdayNineAmUtc(
          new Date(),
          inferTimezoneFromAddresses([
            ...missingDestinations.map((dest) => dest.address),
            ...missingOrigins.map((origin) => origin.address),
          ]),
        )
      : undefined;

  const matrix = await computeRouteMatrix(
    missingOrigins,
    missingDestinations,
    apiMode,
    apiKey,
    async (url, init) => {
      const response = await fetchRoute(url, init);
      return response.text();
    },
    departureTime,
  );

  for (let oIndex = 0; oIndex < missingOrigins.length; oIndex += 1) {
    const origin = missingOrigins[oIndex];
    if (!origin) continue;
    const row = matrix[oIndex] ?? [];
    for (let dIndex = 0; dIndex < missingDestinations.length; dIndex += 1) {
      const dest = missingDestinations[dIndex];
      if (!dest) continue;
      cache[routeCacheKey(origin, apiMode, dest)] = row[dIndex] ?? { status: 'unavailable' };
    }
  }
  return true;
}

function buildEstimatesMap(
  origins: readonly CommuteOrigin[],
  destinations: readonly RouteDestination[],
  cache: Record<string, BaseRouteResult>,
): Record<string, CommuteEstimate> {
  const estimates: Record<string, CommuteEstimate> = {};
  for (const origin of origins) {
    for (const dest of destinations) {
      for (const mode of origin.modes) {
        const base = cache[routeCacheKey(origin, toRoutesApiMode(mode), dest)] ?? { status: 'unavailable' as const };
        estimates[commuteEstimateKey(origin, dest, mode)] = applyCommuteMode(mode, base);
      }
    }
  }
  return estimates;
}

async function fetchRoute(url: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(url, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    redirect: 'error',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error('Google Routes request failed.');
  return response;
}

async function readCommuteCache(): Promise<Record<string, BaseRouteResult>> {
  const stored = await chrome.storage.session.get(COMMUTE_CACHE_KEY);
  const raw = stored[COMMUTE_CACHE_KEY];
  if (!isRecord(raw)) return {};
  const cache: Record<string, BaseRouteResult> = {};
  for (const [key, entry] of Object.entries(raw)) {
    if (!isRecord(entry)) continue;
    if (entry.status === 'unavailable') {
      cache[key] = { status: 'unavailable' };
    } else if (
      entry.status === 'ok' &&
      typeof entry.durationSeconds === 'number' &&
      typeof entry.distanceMeters === 'number'
    ) {
      cache[key] = { status: 'ok', durationSeconds: entry.durationSeconds, distanceMeters: entry.distanceMeters };
    }
  }
  return cache;
}

async function writeCommuteCache(cache: Record<string, BaseRouteResult>): Promise<void> {
  const entries = Object.entries(cache);
  const trimmed =
    entries.length > MAX_COMMUTE_CACHE_ENTRIES
      ? Object.fromEntries(entries.slice(entries.length - MAX_COMMUTE_CACHE_ENTRIES))
      : cache;
  await chrome.storage.session.set({ [COMMUTE_CACHE_KEY]: trimmed });
}
