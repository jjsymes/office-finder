import type { BaseRouteResult, RoutesApiMode, WaypointLike } from '../core/commute.js';
import { isRecord } from './json.js';
import type { FetchJson } from './ports.js';

const ROUTE_MATRIX_URL = 'https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix';
const COMPUTE_ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes';
const FIELD_MASK = 'originIndex,destinationIndex,status,condition,distanceMeters,duration';
const BIKE_ROUTES_FIELD_MASK = 'routes.duration,routes.distanceMeters';
const DURATION_SECONDS = /^(\d+(?:\.\d+)?)s$/;

export type FetchText = (url: string, init: RequestInit) => Promise<string>;
export type RouteDestination = WaypointLike;

export async function computeFastestBikeRoute(
  origin: WaypointLike,
  destination: WaypointLike,
  apiKey: string,
  fetchJson: FetchJson,
): Promise<BaseRouteResult> {
  const response = await fetchJson(COMPUTE_ROUTES_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': BIKE_ROUTES_FIELD_MASK,
    },
    body: JSON.stringify({
      origin: toRouteEndpoint(origin),
      destination: toRouteEndpoint(destination),
      travelMode: 'BICYCLE',
      computeAlternativeRoutes: true,
      languageCode: 'en',
      units: 'METRIC',
    }),
  });

  return selectFastestRoute(response);
}

export function selectFastestRoute(response: unknown): BaseRouteResult {
  if (!isRecord(response) || !Array.isArray(response.routes)) {
    return { status: 'unavailable' };
  }

  let best: { durationSeconds: number; distanceMeters: number } | null = null;
  for (const candidate of response.routes) {
    if (!isRecord(candidate)) continue;
    const durationSeconds = parseDurationSeconds(candidate.duration);
    if (durationSeconds === null) continue;
    const distanceMeters =
      typeof candidate.distanceMeters === 'number' && Number.isFinite(candidate.distanceMeters) && candidate.distanceMeters >= 0
        ? candidate.distanceMeters
        : 0;
    if (
      !best ||
      durationSeconds < best.durationSeconds ||
      (durationSeconds === best.durationSeconds && distanceMeters < best.distanceMeters)
    ) {
      best = { durationSeconds, distanceMeters };
    }
  }

  return best ? { status: 'ok', durationSeconds: best.durationSeconds, distanceMeters: best.distanceMeters } : { status: 'unavailable' };
}

function toRouteEndpoint(point: WaypointLike): { placeId: string } | { address: string } {
  if (point.placeId && point.placeId.trim()) {
    return { placeId: point.placeId.trim() };
  }
  return { address: point.address.trim() };
}

export async function computeRouteMatrix(
  origins: readonly WaypointLike[],
  destinations: readonly WaypointLike[],
  mode: RoutesApiMode,
  apiKey: string,
  fetchText: FetchText,
  departureTime?: string,
): Promise<BaseRouteResult[][]> {
  if (origins.length === 0 || destinations.length === 0) {
    return origins.map(() => destinations.map(() => ({ status: 'unavailable' })));
  }

  const body = buildRequestBody(origins, destinations, mode, departureTime);
  const raw = await fetchText(ROUTE_MATRIX_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': FIELD_MASK,
    },
    body: JSON.stringify(body),
  });

  return parseRouteMatrixPayload(raw, origins.length, destinations.length);
}

function toWaypoint(point: WaypointLike): { waypoint: { placeId: string } | { address: string } } {
  if (point.placeId && point.placeId.trim()) {
    return { waypoint: { placeId: point.placeId.trim() } };
  }
  return { waypoint: { address: point.address.trim() } };
}

function buildRequestBody(
  origins: readonly WaypointLike[],
  destinations: readonly WaypointLike[],
  mode: RoutesApiMode,
  departureTime?: string,
): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    origins: origins.map(toWaypoint),
    destinations: destinations.map(toWaypoint),
    travelMode: toGoogleTravelMode(mode),
    languageCode: 'en',
    units: 'METRIC',
  };
  if (mode === 'train') {
    payload.transitPreferences = { allowedTravelModes: ['RAIL'] };
  } else if (mode === 'bus') {
    payload.transitPreferences = { allowedTravelModes: ['BUS'] };
  }
  if ((mode === 'train' || mode === 'bus') && departureTime) {
    payload.departureTime = departureTime;
  }
  return payload;
}

function toGoogleTravelMode(mode: RoutesApiMode): 'DRIVE' | 'WALK' | 'BICYCLE' | 'TRANSIT' {
  switch (mode) {
    case 'car':
      return 'DRIVE';
    case 'walk':
      return 'WALK';
    case 'bike':
      return 'BICYCLE';
    case 'train':
    case 'bus':
      return 'TRANSIT';
  }
}

export function parseRouteMatrixPayload(
  raw: string,
  originCount: number,
  destinationCount: number,
): BaseRouteResult[][] {
  const matrix: BaseRouteResult[][] = Array.from({ length: originCount }, () =>
    Array.from({ length: destinationCount }, () => ({ status: 'unavailable' })),
  );

  for (const entry of parseEntries(raw)) {
    const parsed = parseMatrixEntry(entry, originCount, destinationCount);
    if (!parsed) continue;
    const row = matrix[parsed.originIndex];
    if (row) row[parsed.destinationIndex] = parsed.result;
  }
  return matrix;
}

function parseMatrixEntry(
  entry: unknown,
  originCount: number,
  destinationCount: number,
): { originIndex: number; destinationIndex: number; result: BaseRouteResult } | null {
  if (!isRecord(entry)) return null;
  const originIndex = entry.originIndex ?? 0;
  const destinationIndex = entry.destinationIndex;
  if (!isIndexInRange(originIndex, originCount) || !isIndexInRange(destinationIndex, destinationCount)) return null;

  if (hasErrorStatus(entry.status) || (typeof entry.condition === 'string' && entry.condition !== 'ROUTE_EXISTS')) {
    return { originIndex, destinationIndex, result: { status: 'unavailable' } };
  }
  const durationSeconds = parseDurationSeconds(entry.duration);
  if (durationSeconds === null) {
    return { originIndex, destinationIndex, result: { status: 'unavailable' } };
  }
  const distanceMeters =
    typeof entry.distanceMeters === 'number' && Number.isFinite(entry.distanceMeters) && entry.distanceMeters >= 0
      ? entry.distanceMeters
      : 0;
  return { originIndex, destinationIndex, result: { status: 'ok', durationSeconds, distanceMeters } };
}

function isIndexInRange(value: unknown, length: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < length;
}

function parseEntries(raw: string): unknown[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    if (isRecord(parsed)) return [parsed];
  } catch {
    // Fall through to NDJSON parsing if the server streams one JSON object per line.
  }

  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const items: unknown[] = [];
  for (const line of lines) {
    const parsed: unknown = JSON.parse(line);
    items.push(parsed);
  }
  return items;
}

function hasErrorStatus(status: unknown): boolean {
  if (!isRecord(status)) return false;
  return typeof status.code === 'number' && status.code !== 0;
}

function parseDurationSeconds(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = DURATION_SECONDS.exec(value.trim());
  if (!match) return null;
  const seconds = Number(match[1]);
  return Number.isFinite(seconds) && seconds >= 0 ? Math.round(seconds) : null;
}
