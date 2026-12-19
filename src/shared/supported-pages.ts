const LINKEDIN_HOST = /(?:^|\.)linkedin\.com$/i;
const LINKEDIN_JOB_VIEW_PATH = /^\/jobs\/view\//i;
const LINKEDIN_JOB_BROWSER_PATH =
  /^\/jobs\/(?:search|search-results|collections|recommended|explore)(?:\/|$)|^\/jobs\/[^/]+-jobs(?:\/|-|$)/i;
const JOB_ID_QUERY_PARAMS = ['currentJobId', 'selectedJobId'] as const;

export function isSupportedJobPage(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  const parsed = parseUrl(rawUrl);
  if (!parsed) return false;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  if (LINKEDIN_HOST.test(parsed.hostname)) {
    return isSupportedLinkedInJobPage(parsed);
  }
  return false;
}

function isSupportedLinkedInJobPage(url: URL): boolean {
  if (LINKEDIN_JOB_VIEW_PATH.test(url.pathname)) return true;
  if (LINKEDIN_JOB_BROWSER_PATH.test(url.pathname)) return true;

  for (const param of JOB_ID_QUERY_PARAMS) {
    const value = url.searchParams.get(param)?.trim();
    if (value && /^\d+$/.test(value)) return true;
  }

  return false;
}

function parseUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}
