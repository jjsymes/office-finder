import {
  applyCommuteMode,
  BIKESHARE_DOCK_OVERHEAD_SECONDS,
  BIKESHARE_DOCK_WALK_METERS,
  buildDirectionsUrl,
  commuteEstimateKey,
  destinationCacheKey,
  formatCommuteSummary,
  formatDistance,
  formatDuration,
  formatSelectedModesLabel,
  inferTimezoneFromAddresses,
  isCommuteMode,
  nextTuesdayNineAmUtc,
  normaliseCommuteModes,
  normaliseCommuteOrigins,
  toRoutesApiMode,
} from '../../src/core/commute';

describe('commute domain helpers', () => {
  it('validates modes, normalises multi-select mode lists in canonical order, and formats summary labels', () => {
    expect(isCommuteMode('train')).toBe(true);
    expect(isCommuteMode('bikeshare')).toBe(true);
    expect(isCommuteMode('helicopter')).toBe(false);
    expect(toRoutesApiMode('bikeshare')).toBe('bike');
    expect(toRoutesApiMode('bus')).toBe('bus');

    expect(normaliseCommuteModes(['walk', 'train', 'walk'])).toEqual(['train', 'walk']);
    expect(normaliseCommuteModes([])).toEqual(['train']);
    expect(normaliseCommuteModes('bike')).toEqual(['bike']);

    expect(formatSelectedModesLabel(['train'])).toBe('Train');
    expect(formatSelectedModesLabel(['bike', 'train'])).toBe('Train, Bike');
    expect(formatSelectedModesLabel(['train', 'bus', 'bike'])).toBe('3 modes');
  });

  it('normalises labeled origins with per-origin default modes, deduplicates IDs, and caps at 5 origins', () => {
    const origins = normaliseCommuteOrigins(
      [
        { id: 'home', label: '  Home ', address: ' SW1A 1AA ', placeId: 'ChIJ-1', modes: ['bike', 'train'] },
        { id: 'home', label: 'Duplicate ID', address: 'E1 6AN', placeId: null, modes: ['bus'] },
        { id: 'gym', label: '', address: 'N1 9AL', placeId: null },
        { id: 'blank', label: 'Empty', address: '   ', placeId: null },
        { id: 'o3', label: 'Three', address: 'W1A 1AA', placeId: null, modes: ['walk'] },
        { id: 'o4', label: 'Four', address: 'SE1 9SG', placeId: null },
        { id: 'o5', label: 'Five', address: 'EC2N 4BQ', placeId: null },
        { id: 'o6', label: 'Six (dropped)', address: 'NW1 2DB', placeId: null },
      ],
      ['bikeshare'],
    );
    expect(origins).toEqual([
      { id: 'home', label: 'Home', address: 'SW1A 1AA', placeId: 'ChIJ-1', modes: ['train', 'bike'] },
      { id: 'gym', label: 'Location 2', address: 'N1 9AL', placeId: null, modes: ['bikeshare'] },
      { id: 'o3', label: 'Three', address: 'W1A 1AA', placeId: null, modes: ['walk'] },
      { id: 'o4', label: 'Four', address: 'SE1 9SG', placeId: null, modes: ['bikeshare'] },
      { id: 'o5', label: 'Five', address: 'EC2N 4BQ', placeId: null, modes: ['bikeshare'] },
    ]);
  });

  it('adds estimated dock walk overhead only for bikeshare', () => {
    const base = { status: 'ok' as const, durationSeconds: 1080, distanceMeters: 4200 };
    expect(applyCommuteMode('bike', base)).toEqual({
      status: 'ok',
      mode: 'bike',
      durationSeconds: 1080,
      distanceMeters: 4200,
      estimated: false,
    });
    expect(applyCommuteMode('bikeshare', base)).toEqual({
      status: 'ok',
      mode: 'bikeshare',
      durationSeconds: 1080 + BIKESHARE_DOCK_OVERHEAD_SECONDS,
      distanceMeters: 4200 + BIKESHARE_DOCK_WALK_METERS,
      estimated: true,
    });
    expect(applyCommuteMode('train', { status: 'unavailable' })).toEqual({ status: 'unavailable', mode: 'train' });
  });

  it('formats durations, distances, and commute summaries cleanly', () => {
    expect(formatDuration(20)).toBe('1 min');
    expect(formatDuration(1440)).toBe('24 min');
    expect(formatDuration(3600)).toBe('1 hr');
    expect(formatDuration(4320)).toBe('1 hr 12 min');

    expect(formatDistance(650)).toBe('650 m');
    expect(formatDistance(4200)).toBe('4.2 km');
    expect(formatDistance(5000)).toBe('5 km');
    expect(formatDistance(124500)).toBe('125 km');

    expect(
      formatCommuteSummary({ status: 'ok', mode: 'train', durationSeconds: 1500, distanceMeters: 6400, estimated: false }),
    ).toBe('25 min · 6.4 km');
    expect(
      formatCommuteSummary({ status: 'ok', mode: 'bikeshare', durationSeconds: 1440, distanceMeters: 4600, estimated: true }),
    ).toBe('~24 min · 4.6 km (est.)');
    expect(formatCommuteSummary({ status: 'unavailable', mode: 'bus' })).toBe('No route');
  });

  it('builds Google Maps directions URLs with optional origin/destination place IDs and stable cache keys', () => {
    const url = new URL(buildDirectionsUrl('SW1A 1AA', '1 High St, London', 'train', 'place-123', 'origin-99'));
    expect(url.origin + url.pathname).toBe('https://www.google.com/maps/dir/');
    expect(url.searchParams.get('origin')).toBe('SW1A 1AA');
    expect(url.searchParams.get('origin_place_id')).toBe('origin-99');
    expect(url.searchParams.get('destination')).toBe('1 High St, London');
    expect(url.searchParams.get('travelmode')).toBe('transit');
    expect(url.searchParams.get('destination_place_id')).toBe('place-123');

    const bikeUrl = new URL(buildDirectionsUrl('E1 6AN', '10 Bishopsgate', 'bikeshare'));
    expect(bikeUrl.searchParams.get('travelmode')).toBe('bicycling');
    expect(bikeUrl.searchParams.get('origin_place_id')).toBeNull();
    expect(bikeUrl.searchParams.get('destination_place_id')).toBeNull();

    expect(destinationCacheKey('1 High St, London', 'place-123')).toBe('place:place-123');
    expect(destinationCacheKey('  1 High St,  London ', null)).toBe('addr:1 high st, london');
    expect(
      commuteEstimateKey({ address: 'SW1A 1AA', placeId: 'origin-99' }, { address: '1 High St', placeId: 'place-123' }, 'bike'),
    ).toBe('place:origin-99|bike|place:place-123');
  });

  it('computes next Tuesday at 09:00 in the target IANA timezone across GMT, BST, EDT, half-hour offsets, and Tuesday rollover', () => {
    // Saturday Dec 19, 2026 00:16 UTC -> Tuesday Dec 22, 2026 09:00 GMT
    expect(nextTuesdayNineAmUtc(new Date('2026-12-19T00:16:00Z'), 'Europe/London')).toBe('2026-12-22T09:00:00.000Z');
    // Tuesday Dec 22, 2026 08:00 UTC -> next Tuesday Dec 29, 2026 09:00 GMT (always strictly future weekday)
    expect(nextTuesdayNineAmUtc(new Date('2026-12-22T08:00:00Z'), 'Europe/London')).toBe('2026-12-29T09:00:00.000Z');
    // Summer BST (UTC+1): Saturday Jul 4, 2026 -> Tuesday Jul 7, 2026 09:00 BST === 08:00 UTC
    expect(nextTuesdayNineAmUtc(new Date('2026-07-04T10:00:00Z'), 'Europe/London')).toBe('2026-07-07T08:00:00.000Z');
    // Summer EDT (UTC-4): Saturday Jul 4, 2026 -> Tuesday Jul 7, 2026 09:00 EDT === 13:00 UTC
    expect(nextTuesdayNineAmUtc(new Date('2026-07-04T10:00:00Z'), 'America/New_York')).toBe('2026-07-07T13:00:00.000Z');
    // India IST (UTC+5:30): Saturday Dec 19, 2026 -> Tuesday Dec 22, 2026 09:00 IST === 03:30 UTC
    expect(nextTuesdayNineAmUtc(new Date('2026-12-19T00:16:00Z'), 'Asia/Kolkata')).toBe('2026-12-22T03:30:00.000Z');
  });

  it('infers destination/origin timezone from addresses and falls back cleanly', () => {
    expect(inferTimezoneFromAddresses(['Bank of England, London EC2R 8AH, UK'], 'America/New_York')).toBe('Europe/London');
    expect(inferTimezoneFromAddresses(['350 5th Ave, New York, NY 10118'], 'Europe/London')).toBe('America/New_York');
    expect(inferTimezoneFromAddresses(['123 Mystery Rd'], 'Europe/Berlin')).toBe('Europe/Berlin');
  });
});
