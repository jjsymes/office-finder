import { collectPageSnapshot } from '../../src/extract/snapshot';
import { popupServices } from '../../src/popup/services';
import { ROUTES_ORIGIN } from '../../src/shared/permissions';
import { createFakeStorageArea } from '../helpers/fake-storage-area';

type ChromeMock = {
  tabs: { query: jest.Mock };
  scripting: { executeScript: jest.Mock };
  permissions: { contains: jest.Mock };
  storage: {
    local: ReturnType<typeof createFakeStorageArea>;
    session: {
      get: jest.Mock;
      set: jest.Mock;
      remove: jest.Mock;
    };
  };
};

function installChromeMock(
  initialLocal?: Record<string, unknown>,
  initialSession?: Record<string, unknown>,
): ChromeMock {
  const local = createFakeStorageArea(initialLocal);
  const sessionArea = createFakeStorageArea(initialSession);
  const mock: ChromeMock = {
    tabs: { query: jest.fn() },
    scripting: { executeScript: jest.fn() },
    permissions: { contains: jest.fn(async () => true) },
    storage: {
      local,
      session: {
        get: jest.fn((keys) => sessionArea.get(keys)),
        set: jest.fn((items) => sessionArea.set(items)),
        remove: jest.fn((keys) => sessionArea.remove(keys)),
      },
    },
  };
  (globalThis as unknown as { chrome: ChromeMock }).chrome = mock;
  return mock;
}

describe('popupServices', () => {
  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  it('infers a listing when executeScript returns a valid page snapshot on an https tab', async () => {
    const chromeMock = installChromeMock();
    chromeMock.tabs.query.mockResolvedValue([{ id: 7, url: 'https://www.linkedin.com/jobs/view/555/' }]);
    chromeMock.scripting.executeScript.mockResolvedValue([
      {
        result: {
          url: 'https://www.linkedin.com/jobs/view/555/',
          title: 'Engineer | LinkedIn',
          jsonLd: [],
          linkedin: {
            jobId: '555',
            companies: ['Acme'],
            locations: ['London, UK · 1 day ago'],
            workplaceTypes: ['Hybrid'],
          },
          meta: { siteName: 'LinkedIn', ogTitle: null, description: null },
        },
      },
    ]);

    await expect(popupServices.detectListing()).resolves.toEqual({
      company: 'Acme',
      location: 'London, UK',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:555',
      source: 'linkedin-dom',
    });
    expect(chromeMock.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 7, allFrames: true },
      func: collectPageSnapshot,
      args: ['https://www.linkedin.com/jobs/view/555/'],
    });
  });

  it('reads the job card from an embedded LinkedIn iframe when the top shell frame is empty', async () => {
    const chromeMock = installChromeMock();
    const tabUrl = 'https://www.linkedin.com/jobs/view/4417164240/';
    chromeMock.tabs.query.mockResolvedValue([{ id: 12, url: tabUrl }]);
    chromeMock.scripting.executeScript.mockResolvedValue([
      {
        frameId: 0,
        result: {
          url: tabUrl,
          title: 'LinkedIn',
          jsonLd: [],
          linkedin: { jobId: '4417164240', companies: [], locations: [], workplaceTypes: [] },
          meta: { siteName: 'LinkedIn', ogTitle: null, description: null },
        },
      },
      {
        frameId: 1,
        result: {
          url: tabUrl,
          title: '',
          jsonLd: [],
          linkedin: {
            jobId: '4417164240',
            companies: ['OpenAI'],
            locations: ['London, England, United Kingdom'],
            workplaceTypes: ['On-site'],
          },
          meta: { siteName: null, ogTitle: null, description: null },
        },
      },
    ]);

    await expect(popupServices.detectListing()).resolves.toEqual({
      company: 'OpenAI',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4417164240',
      source: 'linkedin-dom',
    });
    expect(chromeMock.scripting.executeScript).toHaveBeenCalledWith({
      target: { tabId: 12, allFrames: true },
      func: collectPageSnapshot,
      args: [tabUrl],
    });
  });

  it('prefers a complete listing over partial frames and ranks linkedin-dom above json-ld and meta', async () => {
    const chromeMock = installChromeMock();
    const tabUrl = 'https://www.linkedin.com/jobs/view/4417164240/';
    chromeMock.tabs.query.mockResolvedValue([{ id: 15, url: tabUrl }]);
    chromeMock.scripting.executeScript.mockResolvedValueOnce([
      {
        frameId: 0,
        result: {
          url: tabUrl,
          title: 'Software Engineer - OpenAI | LinkedIn',
          jsonLd: [],
          linkedin: { jobId: '4417164240', companies: [], locations: [], workplaceTypes: [] },
          meta: { siteName: 'LinkedIn', ogTitle: 'OpenAI hiring Software Engineer in London | LinkedIn', description: null },
        },
      },
      {
        frameId: 1,
        result: {
          url: tabUrl,
          title: '',
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'OpenAI' },
              jobLocation: { address: { addressLocality: 'London', addressCountry: 'GB' } },
            }),
          ],
          linkedin: null,
          meta: { siteName: null, ogTitle: null, description: null },
        },
      },
      {
        frameId: 2,
        result: {
          url: tabUrl,
          title: '',
          jsonLd: [],
          linkedin: {
            jobId: '4417164240',
            companies: ['OpenAI'],
            locations: ['London, England, United Kingdom'],
            workplaceTypes: ['On-site'],
          },
          meta: { siteName: null, ogTitle: null, description: null },
        },
      },
    ]);

    await expect(popupServices.detectListing()).resolves.toEqual({
      company: 'OpenAI',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4417164240',
      source: 'linkedin-dom',
    });

    chromeMock.scripting.executeScript.mockResolvedValueOnce([
      {
        frameId: 0,
        result: {
          url: tabUrl,
          title: '',
          jsonLd: [],
          linkedin: { jobId: '4417164240', companies: ['OpenAI'], locations: [], workplaceTypes: [] },
          meta: { siteName: null, ogTitle: null, description: null },
        },
      },
      {
        frameId: 1,
        result: {
          url: tabUrl,
          title: '',
          jsonLd: [
            JSON.stringify({
              '@type': 'JobPosting',
              hiringOrganization: { name: 'OpenAI' },
              jobLocation: { address: { addressLocality: 'London', addressCountry: 'GB' } },
            }),
          ],
          linkedin: null,
          meta: { siteName: null, ogTitle: null, description: null },
        },
      },
    ]);

    await expect(popupServices.detectListing()).resolves.toEqual({
      company: 'OpenAI',
      location: 'London, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:4417164240',
      source: 'json-ld',
    });
  });

  it('merges partial company and location across frames when no single frame has both', async () => {
    const chromeMock = installChromeMock();
    const tabUrl = 'https://www.linkedin.com/jobs/view/4417164240/';
    chromeMock.tabs.query.mockResolvedValue([{ id: 18, url: tabUrl }]);
    chromeMock.scripting.executeScript.mockResolvedValue([
      {
        frameId: 0,
        result: {
          url: tabUrl,
          title: 'Software Engineer - OpenAI | LinkedIn',
          jsonLd: [],
          linkedin: { jobId: '4417164240', companies: [], locations: [], workplaceTypes: [] },
          meta: { siteName: 'LinkedIn', ogTitle: 'Software Engineer - OpenAI | LinkedIn', description: null },
        },
      },
      {
        frameId: 1,
        result: {
          url: tabUrl,
          title: '',
          jsonLd: [],
          linkedin: {
            jobId: '4417164240',
            companies: [],
            locations: ['London, England, United Kingdom'],
            workplaceTypes: ['On-site'],
          },
          meta: { siteName: null, ogTitle: null, description: null },
        },
      },
    ]);

    await expect(popupServices.detectListing()).resolves.toEqual({
      company: 'OpenAI',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4417164240',
      source: 'linkedin-dom',
    });
  });

  it('returns null without scripting on non-http(s) tabs, malformed snapshots, or executeScript errors', async () => {
    const chromeMock = installChromeMock();
    chromeMock.tabs.query.mockResolvedValue([{ id: 3, url: 'chrome://extensions/' }]);
    await expect(popupServices.detectListing()).resolves.toBeNull();
    expect(chromeMock.scripting.executeScript).not.toHaveBeenCalled();

    chromeMock.tabs.query.mockResolvedValue([{ id: 4, url: 'https://example.com/job' }]);
    chromeMock.scripting.executeScript.mockResolvedValue([{ result: { url: 123 } }]);
    await expect(popupServices.detectListing()).resolves.toBeNull();

    chromeMock.scripting.executeScript.mockRejectedValue(new Error('Cannot access tab'));
    await expect(popupServices.detectListing()).resolves.toBeNull();
  });

  it('restores drafts with or without sourceKey, placesOffices, and aiAnswer', async () => {
    const chromeMock = installChromeMock();
    chromeMock.storage.session.get.mockResolvedValueOnce({
      draft: { company: 'Acme', location: 'London', provider: 'openai', clue: '', mode: 'places', job: null },
    });
    await expect(popupServices.restore()).resolves.toEqual({
      company: 'Acme',
      location: 'London',
      provider: 'openai',
      clue: '',
      mode: 'places',
      job: null,
      sourceKey: null,
      placesOffices: null,
      aiAnswer: null,
      commuteModeOverrides: null,
    });

    const offices = [{ name: 'Acme HQ', address: '1 High St, London', placeId: 'p1', city: 'London', country: 'UK' }];
    chromeMock.storage.session.get.mockResolvedValueOnce({
      draft: {
        company: 'Acme',
        location: 'London',
        provider: 'openai',
        clue: '',
        mode: 'places',
        job: null,
        sourceKey: 'linkedin:123',
        placesOffices: offices,
      },
    });
    await expect(popupServices.restore()).resolves.toMatchObject({
      sourceKey: 'linkedin:123',
      placesOffices: offices,
      aiAnswer: null,
    });
  });

  it('fetches only each origin’s selected modes, uses fastest alternative bike route, caches in session, and reuses bike for bikeshare', async () => {
    const chromeMock = installChromeMock({
      'settings:placesApiKey': 'AIza-key',
    });
    chromeMock.permissions.contains.mockImplementation(async ({ origins }: { origins: string[] }) =>
      origins.includes(ROUTES_ORIGIN),
    );
    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (url.includes(':computeRoutes')) {
        return Response.json({
          routes: [
            { duration: '1500s', distanceMeters: 5200 },
            { duration: '1140s', distanceMeters: 4800 },
          ],
        });
      }
      const body = JSON.parse(String(init?.body));
      const originCount = (body.origins as unknown[]).length;
      const destCount = (body.destinations as unknown[]).length;
      const items: Array<Record<string, unknown>> = [];
      for (let o = 0; o < originCount; o += 1) {
        for (let d = 0; d < destCount; d += 1) {
          items.push({
            originIndex: o,
            destinationIndex: d,
            status: {},
            condition: 'ROUTE_EXISTS',
            distanceMeters: 4000 + o * 500 + d * 100,
            duration: `${1200 + o * 180 + d * 60}s`,
          });
        }
      }
      return new Response(JSON.stringify(items), { status: 200 });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    try {
      const home = { id: 'home', label: 'Home', address: 'Clapham Junction, London', placeId: 'ChIJ-home', modes: ['bike' as const, 'bikeshare' as const] };
      const gym = { id: 'gym', label: 'Gym', address: 'Waterloo, London', placeId: null, modes: ['bus' as const] };
      const destinations = [
        { address: '1 High St, London', placeId: 'place-0' },
        { address: '2 High St, London', placeId: 'place-1' },
      ];

      // Home asks for bike+bikeshare (2 computeRoutes calls, NOT 4!) and Gym asks ONLY for bus (1 matrix call with 1 origin!)
      const result = await popupServices.fetchCommutes(destinations, [home, gym]);
      expect(result.status).toBe('ok');
      expect(fetchMock).toHaveBeenCalledTimes(3);

      const bikeCalls = fetchMock.mock.calls.filter(([url]) => url.includes(':computeRoutes'));
      const matrixCalls = fetchMock.mock.calls.filter(([url]) => url.includes(':computeRouteMatrix'));
      expect(bikeCalls).toHaveLength(2);
      expect(matrixCalls).toHaveLength(1);
      const busBody = JSON.parse(String(matrixCalls[0]![1]?.body));
      expect(busBody.origins).toEqual([{ waypoint: { address: 'Waterloo, London' } }]);
      expect(busBody.destinations).toHaveLength(2);
      expect(busBody.travelMode).toBe('TRANSIT');
      expect(busBody.transitPreferences).toEqual({ allowedTravelModes: ['BUS'] });
      expect(busBody.departureTime).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00:00\.000Z$/);
      expect(new Date(String(busBody.departureTime)).getUTCDay()).toBe(2);

      expect(result).toMatchObject({
        status: 'ok',
        estimates: {
          'place:ChIJ-home|bike|place:place-0': {
            status: 'ok',
            mode: 'bike',
            durationSeconds: 1140,
            distanceMeters: 4800,
            estimated: false,
          },
          'place:ChIJ-home|bikeshare|place:place-0': {
            status: 'ok',
            mode: 'bikeshare',
            durationSeconds: 1140 + 360,
            distanceMeters: 4800 + 400,
            estimated: true,
          },
          'addr:waterloo, london|bus|place:place-0': {
            status: 'ok',
            mode: 'bus',
            durationSeconds: 1200,
            distanceMeters: 4000,
            estimated: false,
          },
        },
      });

      // Re-fetching hits session cache -> 0 new calls
      await popupServices.fetchCommutes(destinations, [home, gym]);
      expect(fetchMock).toHaveBeenCalledTimes(3);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
