import {
  inferListingFromSnapshot,
  type InferredListing,
  type LinkedInDomSnapshot,
  type PageMetaSnapshot,
  type PageSnapshot,
} from '../core/listing.js';
import { collectPageSnapshot } from '../extract/snapshot.js';
import { isRecord } from '../sources/json.js';

const SOURCE_PRIORITY: Record<InferredListing['source'], number> = {
  'linkedin-dom': 3,
  'json-ld': 2,
  meta: 1,
};

export async function detectActiveTabListing(): Promise<InferredListing | null> {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id || !tab.url || !isHttpUrl(tab.url)) return null;
    const injections = await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      func: collectPageSnapshot,
      args: [tab.url],
    });
    const listings: InferredListing[] = [];
    for (const entry of injections) {
      const snapshot = parsePageSnapshot(entry?.result);
      const listing = snapshot ? inferListingFromSnapshot(snapshot) : null;
      if (listing) listings.push(listing);
    }
    return selectBestListing(listings);
  } catch {
    return null;
  }
}

function selectBestListing(listings: readonly InferredListing[]): InferredListing | null {
  if (listings.length === 0) return null;

  const byPriority = [...listings].sort((a, b) => {
    const sourceDiff = SOURCE_PRIORITY[b.source] - SOURCE_PRIORITY[a.source];
    if (sourceDiff !== 0) return sourceDiff;
    return Number(b.workplaceType !== null) - Number(a.workplaceType !== null);
  });
  const complete = byPriority.find((listing) => listing.company !== null && listing.location !== null);
  if (complete) return complete;

  const withCompany = byPriority.find((listing) => listing.company !== null) ?? null;
  const withLocation = byPriority.find((listing) => listing.location !== null) ?? null;

  if (withCompany && withLocation) {
    const primary = SOURCE_PRIORITY[withLocation.source] > SOURCE_PRIORITY[withCompany.source] ? withLocation : withCompany;
    return {
      company: withCompany.company,
      location: withLocation.location,
      workplaceType: primary.workplaceType ?? withCompany.workplaceType ?? withLocation.workplaceType,
      sourceKey: primary.sourceKey,
      source: primary.source,
    };
  }

  return withCompany ?? withLocation ?? byPriority[0] ?? null;
}

function isHttpUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
}

function parsePageSnapshot(value: unknown): PageSnapshot | null {
  if (!isRecord(value)) return null;
  if (typeof value.url !== 'string' || typeof value.title !== 'string') return null;
  const jsonLd = stringArray(value.jsonLd);
  const meta = parsePageMeta(value.meta);
  if (!jsonLd || !meta) return null;
  const linkedin = value.linkedin === null ? null : parseLinkedInDom(value.linkedin);
  if (value.linkedin !== null && !linkedin) return null;
  return { url: value.url, title: value.title, jsonLd, linkedin, meta };
}

function parsePageMeta(value: unknown): PageMetaSnapshot | null {
  if (!isRecord(value)) return null;
  const siteName = nullableString(value.siteName);
  const ogTitle = nullableString(value.ogTitle);
  const description = nullableString(value.description);
  if (siteName === undefined || ogTitle === undefined || description === undefined) return null;
  return { siteName, ogTitle, description };
}

function parseLinkedInDom(value: unknown): LinkedInDomSnapshot | null {
  if (!isRecord(value)) return null;
  const jobId = nullableString(value.jobId);
  const companies = stringArray(value.companies);
  const locations = stringArray(value.locations);
  const workplaceTypes = stringArray(value.workplaceTypes);
  if (jobId === undefined || !companies || !locations || !workplaceTypes) return null;
  return { jobId, companies, locations, workplaceTypes };
}

function nullableString(value: unknown): string | null | undefined {
  return value === null || typeof value === 'string' ? value : undefined;
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  return value.every((item) => typeof item === 'string') ? value : null;
}
