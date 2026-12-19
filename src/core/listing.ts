import { parseJobLocation } from './job-location.js';
import { normaliseCountry } from './location.js';
import { normaliseCompanyName } from './page.js';
import { collapseWhitespace, fold, isPresent } from './text.js';

export interface LinkedInDomSnapshot {
  readonly jobId: string | null;
  readonly companies: readonly string[];
  readonly locations: readonly string[];
  readonly workplaceTypes: readonly string[];
}

export interface PageMetaSnapshot {
  readonly siteName: string | null;
  readonly ogTitle: string | null;
  readonly description: string | null;
}

export interface PageSnapshot {
  readonly url: string;
  readonly title: string;
  readonly jsonLd: readonly string[];
  readonly linkedin: LinkedInDomSnapshot | null;
  readonly meta: PageMetaSnapshot;
}

export interface InferredListing {
  readonly company: string | null;
  readonly location: string | null;
  readonly workplaceType: string | null;
  readonly sourceKey: string;
  readonly source: 'linkedin-dom' | 'json-ld' | 'meta';
}

interface CandidateListing {
  readonly company: string | null;
  readonly location: string | null;
  readonly workplaceType: string | null;
  readonly source: InferredListing['source'];
}

const JOB_QUERY_PARAMS = ['gh_jid', 'jobId', 'jk', 'vjk', 'currentJobId', 'selectedJobId'] as const;
const LINKEDIN_HOST = /(?:^|\.)linkedin\.com$/i;
const LINKEDIN_VIEW_ID = /\/jobs\/view\/(?:[^/]*-)?(\d+)/i;
const LINKEDIN_SPLIT_PATH =
  /^\/jobs\/(?:search|search-results|collections|recommended|explore)\b|^\/jobs\/[^/]+-jobs(?:\/|-|$)/i;
const LINKEDIN_JOB_PATH = /^\/jobs\//i;
const WORKPLACE_TOKEN = /\b(remote|hybrid|on-?site)\b/i;
const BARE_WORKPLACE = /^(?:remote|hybrid|on-?site)$/i;
const MAX_COMPANY_LENGTH = 120;
const MAX_LOCATION_LENGTH = 160;
const MAX_JSON_LD_DEPTH = 10;

const COMPANY_NOISE = new Set([
  'apply',
  'easy apply',
  'follow',
  'following',
  'join now',
  'linkedin',
  'promoted',
  'reposted',
  'save',
  'see more',
  'share',
  'show more',
  'sign in',
  'verified',
  'viewed',
]);

const LOCATION_STANDALONE_NOISE = new Set([
  ...COMPANY_NOISE,
  'about the company',
  'about the job',
  'apply now',
  'dismiss',
  'hiring team',
  'job poster',
  'meet the hiring team',
  'message',
  'more',
  'report this job',
  'saved',
  'see less',
  'show less',
]);

const COMPANY_METRIC = /^\d[\d,–-]*\+?\s+(?:followers?|employees?|connections?|applicants?|alumni)\b/i;
const RESULTS_COUNT = /^\d[\d,]*\+?\s+results?\b/i;
const TIME_AGO = /^(?:reposted\s+)?(?:over\s+)?(?:\d+|an?|one)\s+(?:second|minute|hour|day|week|month|year)s?\s+ago$/i;
const TIME_WORD = /^(?:just\s+now|today|yesterday|reposted|promoted)$/i;
const LOCATION_NOISE =
  /\b(?:applicants?|clicked\s+apply|easy\s+apply|reviewing\s+applicants|actively\s+recruiting|promoted(?:\s+by)?|responses\s+managed|managed\s+off\s+linkedin|be\s+among\s+the\s+first|no\s+longer\s+accepting\s+applications|application\s+submitted|applied\s+on|job\s+poster|meet\s+the\s+hiring\s+team|full-?time|part-?time|contract|temporary|internship|volunteer|entry\s+level|mid-senior\s+level|associate|director|executive|matches\s+your\s+job\s+preferences|see\s+who\b.+\bhas\s+hired|show\s+match\s+details|compare\s+your\s+skills|your\s+profile|how\s+promoted\s+jobs\s+are\s+ranked|jobs\s+that\s+match\s+your\s+profile|based\s+on\s+your\s+profile|determine\s+your\s+fit|you['’]?d\s+be\s+a\s+top\s+applicant|alumni\s+work\s+here)\b/i;
const SALARY_TOKEN = /^[$£€¥₹]\s*\d|\b\d+k(?:\s+[A-Z]{3})?\/(?:yr|year|hr|hour|mo|month)\b/i;
const HAS_LETTER = /\p{L}/u;

export function inferListingFromSnapshot(snapshot: PageSnapshot): InferredListing | null {
  const parsedUrl = parseUrl(snapshot.url);
  const splitPane = isLinkedInSplitPane(parsedUrl);

  const candidates: CandidateListing[] = [];
  if (snapshot.linkedin) {
    const dom = extractFromLinkedInDom(snapshot.linkedin);
    if (dom) candidates.push(dom);
  }
  if (!splitPane) {
    const jsonLd = extractFromJsonLd(snapshot.jsonLd);
    if (jsonLd) candidates.push(jsonLd);
    const meta = extractFromMeta(snapshot, parsedUrl);
    if (meta) candidates.push(meta);
  }

  const primary = candidates[0];
  if (!primary) return null;

  let company = primary.company;
  let location = primary.location;
  let workplaceType = primary.workplaceType;

  for (const fallback of candidates.slice(1)) {
    if (!company && fallback.company) company = fallback.company;
    if (!location && fallback.location) {
      location = fallback.location;
      if (!workplaceType && fallback.workplaceType) workplaceType = fallback.workplaceType;
    }
    if (!workplaceType && fallback.workplaceType) workplaceType = fallback.workplaceType;
  }

  if (!company && !location) return null;
  const sourceKey = buildSourceKey(snapshot, parsedUrl, company, location);
  return { company, location, workplaceType, sourceKey, source: primary.source };
}

function extractFromLinkedInDom(dom: LinkedInDomSnapshot): CandidateListing | null {
  const company = pickCompany(dom.companies);
  const workplaceFromPills = pickWorkplaceType(dom.workplaceTypes);
  const { location, workplaceType } = pickLinkedInLocation(dom.locations, workplaceFromPills, company);
  const resolvedLocation = location ?? (company && workplaceType === 'Remote' ? 'Remote' : null);

  if (!company && !resolvedLocation) return null;
  return { company, location: resolvedLocation, workplaceType, source: 'linkedin-dom' };
}

function pickCompany(candidates: readonly string[]): string | null {
  for (const raw of candidates) {
    const cleaned = cleanCompany(raw);
    if (cleaned) return cleaned;
  }
  return null;
}

function cleanCompany(raw: string | null | undefined): string | null {
  if (!isPresent(raw)) return null;
  const cleaned = raw
    .replace(/^(?:company(?:\s+logo\s+for)?|organization|employer)\s*[:,]\s*/i, '')
    .replace(/\s+logo$/i, '')
    .replace(/\.+$/, '');
  const name = normaliseCompanyName(cleaned);
  if (!name || name.length > MAX_COMPANY_LENGTH || !HAS_LETTER.test(name)) return null;
  const lowered = fold(name);
  if (COMPANY_NOISE.has(lowered) || COMPANY_METRIC.test(name) || TIME_AGO.test(name) || TIME_WORD.test(name)) {
    return null;
  }
  return name;
}

function pickWorkplaceType(values: readonly string[]): string | null {
  for (const raw of values) {
    const type = normaliseWorkplaceType(raw);
    if (type) return type;
  }
  return null;
}

function normaliseWorkplaceType(raw: string | null | undefined): string | null {
  if (!isPresent(raw)) return null;
  const match = WORKPLACE_TOKEN.exec(raw);
  if (!match?.[1]) return null;
  const token = match[1].toLowerCase();
  if (token === 'remote') return 'Remote';
  if (token === 'hybrid') return 'Hybrid';
  return 'On-site';
}

function pickLinkedInLocation(
  candidates: readonly string[],
  workplaceFromPills: string | null,
  company: string | null,
): { location: string | null; workplaceType: string | null } {
  const foldedCompany = company ? fold(company) : null;
  let workplaceType = workplaceFromPills;
  let bareRemoteSeen = false;

  for (const raw of candidates) {
    const segments = raw.split(/[·•]/).map(collapseWhitespace).filter(isPresent);
    for (const segment of segments) {
      const inlineWorkplace = normaliseWorkplaceType(segment);
      if (BARE_WORKPLACE.test(segment)) {
        if (!workplaceType && inlineWorkplace) workplaceType = inlineWorkplace;
        if (inlineWorkplace === 'Remote') bareRemoteSeen = true;
        continue;
      }
      if (!isValidLocationSegment(segment, foldedCompany)) continue;
      const effectiveWorkplace = workplaceType ?? inlineWorkplace;
      const formatted = formatParsedLocation(segment, effectiveWorkplace);
      if (formatted) return { location: formatted, workplaceType: effectiveWorkplace };
    }
  }

  if (bareRemoteSeen) return { location: 'Remote', workplaceType: 'Remote' };
  return { location: null, workplaceType };
}

function isValidLocationSegment(segment: string, foldedCompany: string | null): boolean {
  if (segment.length > MAX_LOCATION_LENGTH || !HAS_LETTER.test(segment)) return false;
  const foldedSegment = fold(segment);
  if (foldedCompany && foldedSegment === foldedCompany) return false;
  if (LOCATION_STANDALONE_NOISE.has(foldedSegment)) return false;
  if (
    COMPANY_METRIC.test(segment) ||
    RESULTS_COUNT.test(segment) ||
    TIME_AGO.test(segment) ||
    TIME_WORD.test(segment) ||
    LOCATION_NOISE.test(segment) ||
    SALARY_TOKEN.test(segment)
  ) {
    return false;
  }
  return true;
}

function formatParsedLocation(rawLocation: string | null, workplaceType: string | null): string | null {
  const place = parseJobLocation(rawLocation, workplaceType);
  if (!place) return null;
  if (!place.isRemote) return place.rawText;
  if (/^remote$/i.test(place.rawText)) return 'Remote';
  if (/\bremote\b/i.test(place.rawText)) return place.rawText;
  return `${place.rawText} (Remote)`;
}

function extractFromJsonLd(scripts: readonly string[]): CandidateListing | null {
  for (const raw of scripts) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const postings = findJobPostings(parsed, 0);
    for (const posting of postings) {
      const listing = parseJobPostingNode(posting);
      if (listing) return listing;
    }
  }
  return null;
}

function findJobPostings(node: unknown, depth: number): Record<string, unknown>[] {
  if (depth > MAX_JSON_LD_DEPTH || node === null || typeof node !== 'object') return [];
  if (Array.isArray(node)) {
    return node.flatMap(item => findJobPostings(item, depth + 1));
  }
  const record = node as Record<string, unknown>;
  const results: Record<string, unknown>[] = [];
  if (isJobPostingType(record['@type'])) results.push(record);
  if (record['@graph'] !== undefined) {
    results.push(...findJobPostings(record['@graph'], depth + 1));
  }
  return results;
}

function isJobPostingType(typeValue: unknown): boolean {
  if (typeof typeValue === 'string') return /(?:^|[/:])JobPosting$/i.test(typeValue.trim());
  if (Array.isArray(typeValue)) return typeValue.some(isJobPostingType);
  return false;
}

function parseJobPostingNode(posting: Record<string, unknown>): CandidateListing | null {
  const company = extractOrganizationName(posting.hiringOrganization);
  const workplaceType = isTelecommute(posting.jobLocationType) ? 'Remote' : null;
  const rawPlace = extractJobLocationText(posting.jobLocation) ?? (workplaceType === 'Remote' ? extractApplicantLocation(posting.applicantLocationRequirements) : null);
  const location = rawPlace ? formatParsedLocation(rawPlace, workplaceType) : workplaceType === 'Remote' ? 'Remote' : null;

  if (!company && !location) return null;
  return { company, location, workplaceType, source: 'json-ld' };
}

function extractOrganizationName(org: unknown): string | null {
  if (typeof org === 'string') return cleanCompany(org);
  if (Array.isArray(org)) {
    for (const item of org) {
      const name = extractOrganizationName(item);
      if (name) return name;
    }
    return null;
  }
  if (isObject(org) && typeof org.name === 'string') return cleanCompany(org.name);
  return null;
}

function isTelecommute(value: unknown): boolean {
  if (typeof value === 'string') return /^telecommute$/i.test(value.trim());
  if (Array.isArray(value)) return value.some(isTelecommute);
  return false;
}

function extractJobLocationText(jobLocation: unknown): string | null {
  if (typeof jobLocation === 'string') return cleanPlaceText(jobLocation);
  if (Array.isArray(jobLocation)) {
    for (const entry of jobLocation) {
      const text = extractJobLocationText(entry);
      if (text) return text;
    }
    return null;
  }
  if (!isObject(jobLocation)) return null;
  if (jobLocation.address !== undefined) {
    const addressText = extractPostalAddress(jobLocation.address);
    if (addressText) return addressText;
  }
  if (typeof jobLocation.name === 'string') return cleanPlaceText(jobLocation.name);
  return null;
}

function extractPostalAddress(address: unknown): string | null {
  if (typeof address === 'string') return cleanPlaceText(address);
  if (!isObject(address)) return null;
  const locality = typeof address.addressLocality === 'string' ? collapseWhitespace(address.addressLocality) : '';
  const region = typeof address.addressRegion === 'string' ? collapseWhitespace(address.addressRegion) : '';
  const countryRaw = extractCountryName(address.addressCountry);
  const country = countryRaw ? (normaliseCountry(countryRaw) ?? countryRaw) : '';

  const parts: string[] = [];
  for (const part of [locality, region, country]) {
    if (!part) continue;
    if (parts.some(existing => fold(existing) === fold(part))) continue;
    parts.push(part);
  }
  if (parts.length > 0) return parts.join(', ');
  if (typeof address.streetAddress === 'string') return cleanPlaceText(address.streetAddress);
  return null;
}

function extractCountryName(country: unknown): string | null {
  if (typeof country === 'string') return isPresent(country) ? collapseWhitespace(country) : null;
  if (isObject(country) && typeof country.name === 'string') return isPresent(country.name) ? collapseWhitespace(country.name) : null;
  return null;
}

function extractApplicantLocation(requirements: unknown): string | null {
  if (typeof requirements === 'string') return cleanPlaceText(requirements);
  if (Array.isArray(requirements)) {
    for (const entry of requirements) {
      const name = extractApplicantLocation(entry);
      if (name) return name;
    }
    return null;
  }
  if (isObject(requirements) && typeof requirements.name === 'string') return cleanPlaceText(requirements.name);
  return null;
}

function cleanPlaceText(raw: string): string | null {
  const text = collapseWhitespace(raw);
  return text && text.length <= MAX_LOCATION_LENGTH ? text : null;
}

function extractFromMeta(snapshot: PageSnapshot, parsedUrl: URL | null): CandidateListing | null {
  if (!parsedUrl || !LINKEDIN_HOST.test(parsedUrl.hostname) || !LINKEDIN_JOB_PATH.test(parsedUrl.pathname)) {
    return null;
  }
  const titles = [snapshot.meta.ogTitle, snapshot.title].filter(isPresent).map(collapseWhitespace);
  for (const text of titles) {
    const hiring = parseLinkedInHiringTitle(text);
    if (hiring) return hiring;
    const roleAtCompany = parseLinkedInRoleAtCompanyTitle(text);
    if (roleAtCompany) return roleAtCompany;
    const roleDashCompany = parseLinkedInRoleCompanyTitle(text);
    if (roleDashCompany) return roleDashCompany;
    const rolePipeCompany = parseLinkedInRolePipeCompanyTitle(text);
    if (rolePipeCompany) return rolePipeCompany;
  }
  return null;
}

function parseLinkedInHiringTitle(text: string): CandidateListing | null {
  const withLocation = /^(.+?)\s+hiring\s+(.+)\s+in\s+(.+?)(?:\s*\|\s*LinkedIn(?:\s+Jobs)?)?$/i.exec(text);
  if (withLocation?.[1] && withLocation[3]) {
    const company = cleanCompany(withLocation[1]);
    const workplaceType = normaliseWorkplaceType(withLocation[3]);
    const location = formatParsedLocation(withLocation[3], workplaceType);
    if (company || location) return { company, location, workplaceType, source: 'meta' };
  }
  const withoutLocation = /^(.+?)\s+hiring\s+(.+?)(?:\s*\|\s*LinkedIn(?:\s+Jobs)?)?$/i.exec(text);
  if (withoutLocation?.[1]) {
    const company = cleanCompany(withoutLocation[1]);
    if (company) return { company, location: null, workplaceType: null, source: 'meta' };
  }
  return null;
}

function parseLinkedInRoleAtCompanyTitle(text: string): CandidateListing | null {
  if (/\bjobs\s+in\b/i.test(text)) return null;
  const match = /^.+\s+at\s+([^|]+?)\s+[—–-]\s+([^|]+?)\s*\|\s*LinkedIn(?:\s+Jobs)?$/i.exec(text);
  if (!match?.[1] || !match[2]) return null;
  const company = cleanCompany(match[1]);
  if (!company || /\bjobs$/i.test(company)) return null;
  const workplaceType = normaliseWorkplaceType(match[2]);
  const location = isValidLocationSegment(match[2], fold(company))
    ? formatParsedLocation(match[2], workplaceType)
    : null;
  return { company, location, workplaceType, source: 'meta' };
}

function parseLinkedInRoleCompanyTitle(text: string): CandidateListing | null {
  if (/\bjobs\s+in\b/i.test(text)) return null;
  const match = /^.+\s+-\s+([^|]+?)\s*\|\s*LinkedIn(?:\s+Jobs)?$/i.exec(text);
  if (!match?.[1]) return null;
  const company = cleanCompany(match[1]);
  if (!company || /\bjobs$/i.test(company)) return null;
  return { company, location: null, workplaceType: null, source: 'meta' };
}

function parseLinkedInRolePipeCompanyTitle(text: string): CandidateListing | null {
  if (/\bjobs\s+in\b/i.test(text)) return null;
  const parts = text.split('|').map(collapseWhitespace).filter(isPresent);
  if (parts.length < 3) return null;
  const trailingSite = parts[parts.length - 1];
  if (!trailingSite || !/^LinkedIn(?:\s+Jobs)?$/i.test(trailingSite)) return null;
  const company = cleanCompany(parts[parts.length - 2]);
  if (!company || /\bjobs$/i.test(company)) return null;
  return { company, location: null, workplaceType: null, source: 'meta' };
}

function buildSourceKey(
  snapshot: PageSnapshot,
  parsedUrl: URL | null,
  company: string | null,
  location: string | null,
): string {
  const linkedInId = resolveLinkedInJobId(snapshot, parsedUrl);
  if (linkedInId) return `linkedin:${linkedInId}`;

  const fingerprint = `${fold(company ?? '')}|${fold(location ?? '')}`;
  if (!parsedUrl) return `${snapshot.url.trim()}#${fingerprint}`;

  const params = new URLSearchParams();
  for (const key of JOB_QUERY_PARAMS) {
    const value = parsedUrl.searchParams.get(key);
    if (isPresent(value)) params.set(key, value.trim());
  }
  const query = params.toString();
  const base = `${parsedUrl.origin}${parsedUrl.pathname}`;
  return query ? `${base}?${query}` : `${base}#${fingerprint}`;
}

function resolveLinkedInJobId(snapshot: PageSnapshot, parsedUrl: URL | null): string | null {
  const domId = snapshot.linkedin?.jobId;
  if (isPresent(domId)) return domId.trim();
  if (!parsedUrl || !LINKEDIN_HOST.test(parsedUrl.hostname)) return null;
  const queryId = parsedUrl.searchParams.get('currentJobId') ?? parsedUrl.searchParams.get('selectedJobId');
  if (isPresent(queryId)) return queryId.trim();
  const pathMatch = LINKEDIN_VIEW_ID.exec(parsedUrl.pathname);
  return pathMatch?.[1] ?? null;
}

function isLinkedInSplitPane(parsedUrl: URL | null): boolean {
  if (!parsedUrl || !LINKEDIN_HOST.test(parsedUrl.hostname)) return false;
  return (
    parsedUrl.searchParams.has('currentJobId') ||
    parsedUrl.searchParams.has('selectedJobId') ||
    LINKEDIN_SPLIT_PATH.test(parsedUrl.pathname)
  );
}

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
