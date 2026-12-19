export { inferTimezoneFromAddresses, nextTuesdayNineAmUtc } from './commute-schedule.js';

export const COMMUTE_MODES = ['train', 'bus', 'bike', 'bikeshare', 'walk', 'car'] as const;
export type CommuteMode = (typeof COMMUTE_MODES)[number];
export type RoutesApiMode = Exclude<CommuteMode, 'bikeshare'>;

export const DEFAULT_COMMUTE_MODE: CommuteMode = 'train';
export const DEFAULT_ORIGIN_LABEL = 'Home';
export const MAX_COMMUTE_OFFICES = 5;
export const MAX_COMMUTE_ORIGINS = 5;

/** Approximate walk + unlock/dock overhead added to cycling time for bikeshare trips. */
export const BIKESHARE_DOCK_OVERHEAD_SECONDS = 6 * 60;
export const BIKESHARE_DOCK_WALK_METERS = 400;

export const COMMUTE_MODE_LABELS: Record<CommuteMode, string> = {
  train: 'Train',
  bus: 'Bus',
  bike: 'Bike',
  bikeshare: 'Bikeshare',
  walk: 'Walk',
  car: 'Car',
};

const MAPS_DIRECTIONS_URL = 'https://www.google.com/maps/dir/?api=1';
const MAX_ORIGIN_LABEL_LENGTH = 40;

const GOOGLE_MAPS_TRAVEL_MODE: Record<CommuteMode, string> = {
  train: 'transit',
  bus: 'transit',
  bike: 'bicycling',
  bikeshare: 'bicycling',
  walk: 'walking',
  car: 'driving',
};

export interface CommuteOrigin {
  id: string;
  label: string;
  address: string;
  placeId: string | null;
  modes: CommuteMode[];
}

export interface WaypointLike {
  address: string;
  placeId?: string | null;
}

export interface BaseRouteResult {
  status: 'ok' | 'unavailable';
  durationSeconds?: number;
  distanceMeters?: number;
}

export type CommuteEstimate =
  | {
      status: 'ok';
      mode: CommuteMode;
      durationSeconds: number;
      distanceMeters: number;
      estimated: boolean;
    }
  | {
      status: 'unavailable';
      mode: CommuteMode;
    };

export function isCommuteMode(value: unknown): value is CommuteMode {
  return typeof value === 'string' && (COMMUTE_MODES as readonly string[]).includes(value);
}

export function normaliseCommuteModes(raw: unknown): CommuteMode[] {
  const selected = new Set<CommuteMode>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (isCommuteMode(item)) selected.add(item);
    }
  } else if (isCommuteMode(raw)) {
    selected.add(raw);
  }
  const ordered = COMMUTE_MODES.filter((mode) => selected.has(mode));
  return ordered.length > 0 ? ordered : [DEFAULT_COMMUTE_MODE];
}

export function formatSelectedModesLabel(modes: readonly CommuteMode[]): string {
  const ordered = normaliseCommuteModes(modes);
  if (ordered.length === 1) return COMMUTE_MODE_LABELS[ordered[0]!];
  if (ordered.length === 2) return `${COMMUTE_MODE_LABELS[ordered[0]!]}, ${COMMUTE_MODE_LABELS[ordered[1]!]}`;
  return `${ordered.length} modes`;
}

export function toRoutesApiMode(mode: CommuteMode): RoutesApiMode {
  return mode === 'bikeshare' ? 'bike' : mode;
}

export function applyCommuteMode(mode: CommuteMode, base: BaseRouteResult): CommuteEstimate {
  if (
    base.status !== 'ok' ||
    typeof base.durationSeconds !== 'number' ||
    typeof base.distanceMeters !== 'number'
  ) {
    return { status: 'unavailable', mode };
  }
  if (mode === 'bikeshare') {
    return {
      status: 'ok',
      mode,
      durationSeconds: base.durationSeconds + BIKESHARE_DOCK_OVERHEAD_SECONDS,
      distanceMeters: base.distanceMeters + BIKESHARE_DOCK_WALK_METERS,
      estimated: true,
    };
  }
  return {
    status: 'ok',
    mode,
    durationSeconds: base.durationSeconds,
    distanceMeters: base.distanceMeters,
    estimated: false,
  };
}

export function formatDuration(seconds: number): string {
  const totalMinutes = Math.max(1, Math.round(seconds / 60));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`;
}

export function formatDistance(meters: number): string {
  const safeMeters = Math.max(0, Math.round(meters));
  if (safeMeters < 1000) return `${safeMeters} m`;
  const kilometres = safeMeters / 1000;
  const formatted = kilometres < 100 ? kilometres.toFixed(1).replace(/\.0$/, '') : String(Math.round(kilometres));
  return `${formatted} km`;
}

export function formatCommuteSummary(estimate: CommuteEstimate): string {
  if (estimate.status === 'unavailable') return 'No route';
  const duration = formatDuration(estimate.durationSeconds);
  const distance = formatDistance(estimate.distanceMeters);
  return estimate.estimated ? `~${duration} · ${distance} (est.)` : `${duration} · ${distance}`;
}

export function buildDirectionsUrl(
  origin: string,
  destination: string,
  mode: CommuteMode,
  destinationPlaceId?: string | null,
  originPlaceId?: string | null,
): string {
  const params = new URLSearchParams({
    origin: origin.trim(),
    destination: destination.trim(),
    travelmode: GOOGLE_MAPS_TRAVEL_MODE[mode],
  });
  if (originPlaceId) params.set('origin_place_id', originPlaceId);
  if (destinationPlaceId) params.set('destination_place_id', destinationPlaceId);
  return `${MAPS_DIRECTIONS_URL}&${params.toString()}`;
}

export function destinationCacheKey(address: string, placeId?: string | null): string {
  if (placeId && placeId.trim()) return `place:${placeId.trim()}`;
  return `addr:${address.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

export function originCacheKey(origin: WaypointLike): string {
  return destinationCacheKey(origin.address, origin.placeId);
}

export function commuteEstimateKey(
  origin: WaypointLike,
  destination: WaypointLike,
  mode: CommuteMode,
): string {
  return `${originCacheKey(origin)}|${mode}|${destinationCacheKey(destination.address, destination.placeId)}`;
}

export function normaliseCommuteOrigins(raw: unknown, fallbackModes?: readonly CommuteMode[]): CommuteOrigin[] {
  if (!Array.isArray(raw)) return [];
  const defaultModes = normaliseCommuteModes(fallbackModes);
  const seenIds = new Set<string>();
  const origins: CommuteOrigin[] = [];

  for (const item of raw) {
    if (origins.length >= MAX_COMMUTE_ORIGINS) break;
    const parsed = parseSingleOrigin(item, origins.length, defaultModes);
    if (!parsed || seenIds.has(parsed.id)) continue;
    seenIds.add(parsed.id);
    origins.push(parsed);
  }
  return origins;
}

function parseSingleOrigin(
  item: unknown,
  index: number,
  defaultModes: readonly CommuteMode[],
): CommuteOrigin | null {
  if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
  const record = item as Record<string, unknown>;
  const address = typeof record.address === 'string' ? record.address.trim() : '';
  if (!address) return null;

  const id = typeof record.id === 'string' && record.id.trim() ? record.id.trim() : `origin-${index + 1}`;
  const label =
    typeof record.label === 'string' && record.label.trim()
      ? record.label.trim().slice(0, MAX_ORIGIN_LABEL_LENGTH)
      : index === 0
        ? DEFAULT_ORIGIN_LABEL
        : `Location ${index + 1}`;
  const placeId = typeof record.placeId === 'string' && record.placeId.trim() ? record.placeId.trim() : null;
  const modes =
    Array.isArray(record.modes) && record.modes.length > 0 ? normaliseCommuteModes(record.modes) : [...defaultModes];
  return { id, label, address, placeId, modes };
}
