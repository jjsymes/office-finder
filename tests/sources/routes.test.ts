import { computeFastestBikeRoute, computeRouteMatrix, parseRouteMatrixPayload, selectFastestRoute } from '../../src/sources/routes';

describe('Google Routes computeRouteMatrix adapter', () => {
  it('sends an Essentials-tier multi-origin request with placeId or address waypoints and transitPreferences for train and bus', async () => {
    const fetchText = jest.fn<Promise<string>, [string, RequestInit]>(async () =>
      JSON.stringify([
        { originIndex: 0, destinationIndex: 0, status: {}, condition: 'ROUTE_EXISTS', distanceMeters: 4200, duration: '1440s' },
        { originIndex: 0, destinationIndex: 1, status: {}, condition: 'ROUTE_NOT_FOUND' },
        { originIndex: 1, destinationIndex: 0, status: {}, condition: 'ROUTE_EXISTS', distanceMeters: 2100, duration: '780s' },
        { originIndex: 1, destinationIndex: 1, status: {}, condition: 'ROUTE_EXISTS', distanceMeters: 3100, duration: '960s' },
      ]),
    );

    const results = await computeRouteMatrix(
      [
        { address: 'Clapham Junction, London', placeId: 'ChIJ-origin-1' },
        { address: 'Waterloo, London', placeId: null },
      ],
      [
        { address: '1 High St, London', placeId: 'ChIJ-west' },
        { address: '5 Low St, London', placeId: null },
      ],
      'train',
      'AIza-test-key',
      fetchText,
      '2026-12-22T09:00:00.000Z',
    );

    expect(results).toEqual([
      [
        { status: 'ok', durationSeconds: 1440, distanceMeters: 4200 },
        { status: 'unavailable' },
      ],
      [
        { status: 'ok', durationSeconds: 780, distanceMeters: 2100 },
        { status: 'ok', durationSeconds: 960, distanceMeters: 3100 },
      ],
    ]);

    expect(fetchText).toHaveBeenCalledTimes(1);
    const [url, init] = fetchText.mock.calls[0]!;
    expect(url).toBe('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix');
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': 'AIza-test-key',
      'X-Goog-FieldMask': 'originIndex,destinationIndex,status,condition,distanceMeters,duration',
    });
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({
      origins: [{ waypoint: { placeId: 'ChIJ-origin-1' } }, { waypoint: { address: 'Waterloo, London' } }],
      destinations: [{ waypoint: { placeId: 'ChIJ-west' } }, { waypoint: { address: '5 Low St, London' } }],
      travelMode: 'TRANSIT',
      transitPreferences: { allowedTravelModes: ['RAIL'] },
      departureTime: '2026-12-22T09:00:00.000Z',
      languageCode: 'en',
      units: 'METRIC',
    });
    expect(body.routingPreference).toBeUndefined();
  });

  it.each([
    ['bus', 'TRANSIT', { allowedTravelModes: ['BUS'] }],
    ['bike', 'BICYCLE', undefined],
    ['walk', 'WALK', undefined],
    ['car', 'DRIVE', undefined],
  ] as const)('maps %s to travelMode %s without TRAFFIC_AWARE', async (mode, travelMode, transitPreferences) => {
    const fetchText = jest.fn<Promise<string>, [string, RequestInit]>(async () =>
      JSON.stringify([{ originIndex: 0, destinationIndex: 0, status: {}, condition: 'ROUTE_EXISTS', distanceMeters: 1500, duration: '600s' }]),
    );

    await computeRouteMatrix([{ address: 'SW1A 1AA' }], [{ address: '10 Downing St' }], mode, 'key', fetchText);
    const body = JSON.parse(String(fetchText.mock.calls[0]![1].body));
    expect(body.travelMode).toBe(travelMode);
    expect(body.transitPreferences).toEqual(transitPreferences);
    expect(body.routingPreference).toBeUndefined();
  });

  it('parses NDJSON streams, zero-distance routes, and error status entries safely', () => {
    const ndjson = [
      JSON.stringify({ originIndex: 0, destinationIndex: 1, status: {}, condition: 'ROUTE_EXISTS', duration: '0s' }),
      JSON.stringify({ originIndex: 0, destinationIndex: 0, status: { code: 3 }, condition: 'ROUTE_EXISTS', duration: '120s', distanceMeters: 500 }),
      JSON.stringify({ originIndex: 0, destinationIndex: 2, status: {}, condition: 'ROUTE_EXISTS', duration: '905.4s', distanceMeters: 3100 }),
    ].join('\n');

    expect(parseRouteMatrixPayload(ndjson, 1, 3)).toEqual([
      [
        { status: 'unavailable' },
        { status: 'ok', durationSeconds: 0, distanceMeters: 0 },
        { status: 'ok', durationSeconds: 905, distanceMeters: 3100 },
      ],
    ]);
  });
});

describe('computeFastestBikeRoute', () => {
  it('requests BICYCLE alternative routes on Essentials tier and picks the fastest suggested route', async () => {
    const fetchJson = jest.fn<Promise<unknown>, [string, RequestInit | undefined]>(async () => ({
      routes: [
        { duration: '1680s', distanceMeters: 5400 },
        { duration: '1320s', distanceMeters: 5100 },
        { duration: '1320s', distanceMeters: 4800 },
      ],
    }));

    const result = await computeFastestBikeRoute(
      { address: 'Clapham Junction', placeId: 'ChIJ-orig' },
      { address: '10 Bishopsgate', placeId: null },
      'AIza-bike-key',
      fetchJson,
    );

    expect(result).toEqual({ status: 'ok', durationSeconds: 1320, distanceMeters: 4800 });
    const [url, init] = fetchJson.mock.calls[0]!;
    expect(url).toBe('https://routes.googleapis.com/directions/v2:computeRoutes');
    expect(init?.headers).toEqual({
      'Content-Type': 'application/json',
      'X-Goog-Api-Key': 'AIza-bike-key',
      'X-Goog-FieldMask': 'routes.duration,routes.distanceMeters',
    });
    const body = JSON.parse(String(init?.body));
    expect(body).toEqual({
      origin: { placeId: 'ChIJ-orig' },
      destination: { address: '10 Bishopsgate' },
      travelMode: 'BICYCLE',
      computeAlternativeRoutes: true,
      languageCode: 'en',
      units: 'METRIC',
    });
    expect(body.routingPreference).toBeUndefined();
  });

  it('returns unavailable when no valid cycling routes are returned', () => {
    expect(selectFastestRoute({})).toEqual({ status: 'unavailable' });
    expect(selectFastestRoute({ routes: [] })).toEqual({ status: 'unavailable' });
  });
});
