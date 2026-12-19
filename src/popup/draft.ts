import { normaliseCommuteModes, type CommuteMode } from '../core/commute.js';
import type { Office } from '../core/office.js';
import { isRecord } from '../sources/json.js';
import { isProvider, type Answer, type Evidence, type Query } from './research.js';

export type Mode = 'places' | 'ai';

export interface Draft extends Query {
  mode: Mode;
  job: string | null;
  sourceKey: string | null;
  placesOffices?: Office[] | null;
  aiAnswer?: Answer | null;
  commuteModeOverrides?: Record<string, CommuteMode[]> | null;
}

const DRAFT_STORAGE_KEY = 'draft';

export async function restoreDraft(): Promise<Draft | null> {
  const { draft } = await chrome.storage.session.get(DRAFT_STORAGE_KEY);
  if (!isRecord(draft)) return null;
  const { company, location, provider, clue, mode, job, sourceKey } = draft;
  if (typeof company !== 'string' || typeof location !== 'string' || typeof clue !== 'string') return null;
  if (!isProvider(provider) || (mode !== 'places' && mode !== 'ai') || !(job === null || typeof job === 'string')) {
    return null;
  }
  if (!(sourceKey === undefined || sourceKey === null || typeof sourceKey === 'string')) return null;

  return {
    company,
    location,
    provider,
    clue,
    mode,
    job,
    sourceKey: typeof sourceKey === 'string' ? sourceKey : null,
    placesOffices: parseStoredOffices(draft.placesOffices),
    aiAnswer: parseStoredAnswer(draft.aiAnswer),
    commuteModeOverrides: parseModeOverrides(draft.commuteModeOverrides),
  };
}

export function saveDraft(draft: Draft): Promise<void> {
  return chrome.storage.session.set({ [DRAFT_STORAGE_KEY]: draft });
}

export function clearDraft(): Promise<void> {
  return chrome.storage.session.remove(DRAFT_STORAGE_KEY);
}

function parseModeOverrides(value: unknown): Record<string, CommuteMode[]> | null {
  if (!isRecord(value)) return null;
  const overrides: Record<string, CommuteMode[]> = {};
  for (const [id, modes] of Object.entries(value)) {
    if (Array.isArray(modes) && modes.length > 0) {
      overrides[id] = normaliseCommuteModes(modes);
    }
  }
  return Object.keys(overrides).length > 0 ? overrides : null;
}

function parseStoredOffices(value: unknown): Office[] | null {
  if (!Array.isArray(value)) return null;
  const offices: Office[] = [];
  for (const item of value) {
    if (!isRecord(item)) return null;
    if (typeof item.name !== 'string' || typeof item.address !== 'string') return null;
    const placeId = nullableString(item.placeId);
    const city = nullableString(item.city);
    const country = nullableString(item.country);
    if (placeId === undefined || city === undefined || country === undefined) return null;
    offices.push({ name: item.name, address: item.address, placeId, city, country });
  }
  return offices;
}

function parseStoredAnswer(value: unknown): Answer | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'offices' && Array.isArray(value.offices)) {
    const offices = parseEvidenceList(value.offices);
    return offices ? { kind: 'offices', offices } : null;
  }
  if (value.kind === 'google' && isRecord(value.result)) {
    return parseGoogleAnswer(value.result);
  }
  return null;
}

function parseEvidenceList(items: unknown[]): Evidence[] | null {
  const offices: Evidence[] = [];
  for (const item of items) {
    if (!isRecord(item)) return null;
    if (
      typeof item.name !== 'string' ||
      typeof item.address !== 'string' ||
      typeof item.evidence !== 'string' ||
      typeof item.sourceUrl !== 'string'
    ) {
      return null;
    }
    offices.push({
      name: item.name,
      address: item.address,
      evidence: item.evidence,
      sourceUrl: item.sourceUrl,
    });
  }
  return offices;
}

function parseGoogleAnswer(result: Record<string, unknown>): Answer | null {
  if (typeof result.text !== 'string' || typeof result.suggestions !== 'string' || !Array.isArray(result.citations)) {
    return null;
  }
  const citations: Array<{ title: string; url: string }> = [];
  for (const citation of result.citations) {
    if (!isRecord(citation) || typeof citation.title !== 'string' || typeof citation.url !== 'string') return null;
    citations.push({ title: citation.title, url: citation.url });
  }
  return {
    kind: 'google',
    result: { text: result.text, citations, suggestions: result.suggestions },
  };
}

function nullableString(value: unknown): string | null | undefined {
  return value === null || typeof value === 'string' ? value : undefined;
}
