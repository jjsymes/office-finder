import { parseLocationText } from './location.js';
import { collapseWhitespace } from './text.js';
import type { JobLocation } from './types.js';

const WORKPLACE_SUFFIX = /\s*\((remote|hybrid|on-site)\)\s*$/i;
const METRO_AREA = /^(?:greater\s+)?(.+?)(?:\s+bay)?(?:\s+(?:metropolitan|metro))?(?:\s+area)?$/i;

export function parseJobLocation(locationLine: string | null, workplaceType: string | null): JobLocation | null {
  const firstSegment = collapseWhitespace((locationLine ?? '').split('·')[0] ?? '');
  const workplace = WORKPLACE_SUFFIX.exec(firstSegment)?.[1] ?? workplaceType;
  const rawText = firstSegment.replace(WORKPLACE_SUFFIX, '');
  if (!rawText) return null;

  const isRemote = /^remote$/i.test(workplace ?? '') || /\bremote\b/i.test(rawText);
  const { city, region, country } = parseLocationText(rawText);
  return { city: isRemote || !city ? null : cityOfMetroArea(city), region, country, rawText, isRemote };
}

/** LinkedIn often posts to a metro area: "Greater London", "San Francisco Bay Area". */
function cityOfMetroArea(place: string): string {
  return METRO_AREA.exec(place)?.[1] ?? place;
}
