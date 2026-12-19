import { parseJobLocation } from '../core/job-location.js';
import { normaliseCountry, parseLocationText } from '../core/location.js';
import type { Office } from '../core/office.js';
import { nameVariants } from '../core/page.js';
import { containsPhrase, fold } from '../core/text.js';
import { isRecord, stringField, type JsonRecord } from './json.js';
import type { FetchJson } from './ports.js';

const TEXT_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const FIELD_MASK = 'places.id,places.displayName,places.formattedAddress,places.addressComponents,places.businessStatus,places.types';
const AUTOCOMPLETE_FIELD_MASK = 'suggestions.placePrediction.placeId,suggestions.placePrediction.text';
const MIN_AUTOCOMPLETE_CHARS = 3;
const MAX_AUTOCOMPLETE_RESULTS = 5;
const RETAIL_TYPE = /(?:^|_)(?:atm|store|restaurant|supermarket|cafe|bar|gas_station|shopping_mall|pharmacy)$/;
const OFFICE_NAME = /\b(?:headquarters|hq|head office|corporate office)\b/i;

export interface PlaceSuggestion {
  placeId: string;
  text: string;
}

export async function autocompletePlaces(
  input: string,
  apiKey: string,
  fetchJson: FetchJson,
): Promise<PlaceSuggestion[]> {
  const trimmed = input.trim();
  if (trimmed.length < MIN_AUTOCOMPLETE_CHARS) return [];

  const response = await fetchJson(AUTOCOMPLETE_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': apiKey,
      'X-Goog-FieldMask': AUTOCOMPLETE_FIELD_MASK,
    },
    body: JSON.stringify({ input: trimmed, languageCode: 'en' }),
  });

  if (!isRecord(response)) throw new Error('Invalid Places autocomplete response');
  if (!Array.isArray(response.suggestions)) return [];

  const seen = new Set<string>();
  const suggestions: PlaceSuggestion[] = [];
  for (const item of response.suggestions) {
    if (suggestions.length >= MAX_AUTOCOMPLETE_RESULTS) break;
    if (!isRecord(item) || !isRecord(item.placePrediction)) continue;
    const prediction = item.placePrediction;
    const placeId = stringField(prediction, 'placeId');
    const text = isRecord(prediction.text) ? stringField(prediction.text, 'text') : null;
    if (!placeId || !text || seen.has(placeId)) continue;
    seen.add(placeId);
    suggestions.push({ placeId, text });
  }
  return suggestions;
}

export async function searchOffices(companyName: string, location: string, apiKey: string, fetchJson: FetchJson): Promise<Office[]> {
  const response = await fetchJson(TEXT_SEARCH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': FIELD_MASK },
    body: JSON.stringify({ textQuery: `${companyName} office, ${location}`, languageCode: 'en', pageSize: 20 }),
  });

  return matchingOffices(readPlaces(response), companyName, location);
}

function matchingOffices(places: JsonRecord[], companyName: string, location: string): Office[] {
  const job = parseJobLocation(location, null);
  const names = nameVariants(companyName);
  const city = job?.city ?? null;
  const country = normaliseCountry(job?.country ?? null);
  const offices = places
    .map(place => toOffice(place, city))
    .filter((office): office is Office => office !== null)
    .filter(office => names.some(name => containsPhrase(office.name, name)))
    .filter(office => !country || !office.country || fold(country) === fold(office.country));

  if (city) {
    const matchesCity = (office: Office) => fold(office.city ?? '') === fold(city);
    offices.sort((a, b) => Number(matchesCity(b)) - Number(matchesCity(a)));
  }
  return distinctOffices(offices);
}

function readPlaces(response: unknown): JsonRecord[] {
  if (isRecord(response)) {
    if (Object.keys(response).length === 0) return [];
    if (Array.isArray(response.places) && response.places.every(isRecord)) return response.places;
  }
  throw new Error('Invalid Places response');
}

function toOffice(place: JsonRecord, jobCity: string | null): Office | null {
  const name = isRecord(place.displayName) && stringField(place.displayName, 'text');
  const address = stringField(place, 'formattedAddress');
  if (!name || !address || place.businessStatus === 'CLOSED_PERMANENTLY') return null;
  if (isRetail(place.types) && !OFFICE_NAME.test(name)) return null;

  const components = Array.isArray(place.addressComponents) ? place.addressComponents.filter(isRecord) : [];
  const city = componentText(components, 'locality', 'postal_town', 'administrative_area_level_2');
  const locality = city ?? jobCity;
  if (locality && fold(address.split(',')[0] ?? '') === fold(locality)) return null;
  return {
    name,
    address,
    placeId: stringField(place, 'id'),
    city,
    country: normaliseCountry(componentText(components, 'country') ?? parseLocationText(address).country),
  };
}

function isRetail(types: unknown): boolean {
  return Array.isArray(types) && !types.includes('corporate_office') && types.some(type => typeof type === 'string' && RETAIL_TYPE.test(type));
}

function componentText(components: JsonRecord[], ...types: string[]): string | null {
  for (const type of types) {
    const match = components.find(component => Array.isArray(component.types) && component.types.includes(type));
    if (match) return stringField(match, 'longText') ?? stringField(match, 'shortText');
  }
  return null;
}

function distinctOffices(offices: Office[]): Office[] {
  const ids = new Set<string>();
  const addresses = new Set<string>();
  return offices.filter(({ address, placeId }) => {
    const key = fold(address.replace(/[,.]/g, ' '));
    if (addresses.has(key) || (placeId && ids.has(placeId))) return false;
    addresses.add(key);
    if (placeId) ids.add(placeId);
    return true;
  });
}
