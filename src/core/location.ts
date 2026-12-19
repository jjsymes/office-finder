import { collapseWhitespace, fold, isPresent } from './text.js';

const COUNTRY_ALIASES: Readonly<Record<string, string>> = {
  'united states of america': 'United States',
  usa: 'United States',
  'u.s.': 'United States',
  'u.s.a.': 'United States',
  uk: 'United Kingdom',
  "people's republic of china": 'China',
  'kingdom of the netherlands': 'Netherlands',
  'republic of ireland': 'Ireland',
};

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
const COUNTRY_NAMES = new Set(
  [...allRegionCodes().map((code) => regionNames.of(code)), ...Object.values(COUNTRY_ALIASES)]
    .filter(isPresent)
    .map(fold),
);

export interface ParsedLocationText {
  city: string | null;
  region: string | null;
  country: string | null;
}

export function normaliseCountry(country: string | null): string | null {
  if (!isPresent(country)) return null;
  const trimmed = collapseWhitespace(country);
  return COUNTRY_ALIASES[fold(trimmed)] ?? countryNameFromIsoCode(trimmed) ?? trimmed;
}

/** Reads "City[, Region][, Country]" text such as "London, England, United Kingdom". */
export function parseLocationText(text: string): ParsedLocationText {
  const parts = text.split(',').map(collapseWhitespace).filter(isPresent);
  const last = parts[parts.length - 1];
  const country = last !== undefined && isCountryName(last) ? last : null;
  const [city = null, ...regions] = country ? parts.slice(0, -1) : parts;
  return { city, region: regions.length > 0 ? regions.join(', ') : null, country };
}

function isCountryName(text: string): boolean {
  return COUNTRY_NAMES.has(fold(text)) || fold(text) in COUNTRY_ALIASES;
}

function countryNameFromIsoCode(text: string): string | null {
  if (!/^[a-z]{2}$/i.test(text)) return null;
  const code = text.toUpperCase();
  const name = regionNames.of(code);
  return name && name !== code ? name : null;
}

function allRegionCodes(): string[] {
  const letters = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];
  return letters
    .flatMap((first) => letters.map((second) => first + second))
    .filter((code) => regionNames.of(code) !== code);
}
