import { buildMapsUrl } from '../../src/core/maps';

describe('buildMapsUrl', () => {
  it('builds a Google Maps search URL using the api=1 scheme', () => {
    expect(buildMapsUrl('London')).toBe('https://www.google.com/maps/search/?api=1&query=London');
  });

  it('includes query_place_id when provided', () => {
    expect(buildMapsUrl('Acme HQ, London', 'ChIJ-123')).toBe(
      'https://www.google.com/maps/search/?api=1&query=Acme%20HQ%2C%20London&query_place_id=ChIJ-123',
    );
  });

  it('percent-encodes spaces, punctuation and non-ASCII characters', () => {
    expect(buildMapsUrl('Ben & Jerry’s #1, Zürich')).toBe(
      'https://www.google.com/maps/search/?api=1&query=Ben%20%26%20Jerry%E2%80%99s%20%231%2C%20Z%C3%BCrich',
    );
  });

  it('trims surrounding whitespace from the query', () => {
    expect(buildMapsUrl('  Paris  ')).toBe('https://www.google.com/maps/search/?api=1&query=Paris');
  });
});
