const MAPS_SEARCH_URL = 'https://www.google.com/maps/search/?api=1&query=';

export function buildMapsUrl(query: string, placeId?: string | null): string {
  const search = MAPS_SEARCH_URL + encodeURIComponent(query.trim());
  return placeId ? search + '&query_place_id=' + encodeURIComponent(placeId) : search;
}
