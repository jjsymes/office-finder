/** @jest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { VaultStatus } from '../../src/background/storage';
import { commuteEstimateKey, type CommuteMode, type CommuteOrigin } from '../../src/core/commute';
import type { InferredListing } from '../../src/core/listing';
import type { Office } from '../../src/core/office';
import type { Answer } from '../../src/popup/research';
import type { CommuteLookupResult, Draft, popupServices } from '../../src/popup/services';
import { mountPopup } from '../../src/popup/view';
import type { RouteDestination } from '../../src/sources/routes';

const html = readFileSync(join(__dirname, '../../src/popup/popup.html'), 'utf8');
const first = { name: 'Acme West', address: '1 High St, London', placeId: 'west', city: 'London', country: 'UK' };
const second = { ...first, name: 'Acme East', placeId: 'east', address: '5 Low St' };
const answer: Answer = { kind: 'offices', offices: [{ ...first, evidence: 'A company office.', sourceUrl: 'https://acme.example/office' }] };
const field = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!;
const press = (id: string) => field(id).click();
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function input(id: string, value: string) {
  field(id).value = value;
  field(id).dispatchEvent(new Event('input', { bubbles: true }));
}

function services(
  draft: Draft | null = null,
  detected: InferredListing | null = null,
  options: {
    vaultStatus?: VaultStatus;
    commuteOrigins?: CommuteOrigin[];
    hasPlacesKey?: boolean;
  } = {},
) {
  let currentVault: VaultStatus = options.vaultStatus ?? 'disabled';
  const origins: CommuteOrigin[] = options.commuteOrigins ?? [];
  const hasPlacesKey = options.hasPlacesKey ?? false;

  return {
    restore: jest.fn(async () => draft),
    save: jest.fn(async (data: Draft) => {
      draft = data;
    }),
    clear: jest.fn(async () => {
      draft = null;
    }),
    detectListing: jest.fn<Promise<InferredListing | null>, []>().mockResolvedValue(detected),
    findPlaces: jest.fn<Promise<Office[] | null>, [string, string]>().mockResolvedValue([first, second]),
    beginResearch: jest.fn(async (_query: unknown, id: string) => id),
    checkResearch: jest.fn<Promise<Answer | null>, [string]>().mockResolvedValue(answer),
    openSettings: jest.fn(async () => {}),
    vaultStatus: jest.fn(async () => currentVault),
    unlockVault: jest.fn(async (passphrase: string) => {
      if (passphrase !== 'open-sesame') throw new Error('Incorrect passphrase');
      currentVault = 'unlocked';
    }),
    lockVault: jest.fn(async () => {
      currentVault = 'locked';
    }),
    commuteOrigins: jest.fn(async () => origins),
    hasPlacesKey: jest.fn(async () => hasPlacesKey && currentVault !== 'locked'),
    fetchCommutes: jest.fn<Promise<CommuteLookupResult>, [readonly RouteDestination[], readonly CommuteOrigin[]]>(
      async (destinations, activeOrigins) => {
        if (activeOrigins.length === 0) return { status: 'unconfigured' };
        if (currentVault === 'locked') return { status: 'locked', origins: [...activeOrigins] };
        const estimates: Record<
          string,
          { status: 'ok'; mode: CommuteMode; durationSeconds: number; distanceMeters: number; estimated: boolean }
        > = {};
        for (const origin of activeOrigins) {
          for (const dest of destinations) {
            for (const mode of origin.modes) {
              estimates[commuteEstimateKey(origin, dest, mode)] = {
                status: 'ok',
                mode,
                durationSeconds: mode === 'walk' ? 2400 : mode === 'bike' ? 1080 : 1200,
                distanceMeters: origin.label === 'Gym' ? 2100 : 4200,
                estimated: mode === 'bikeshare',
              };
            }
          }
        }
        return { status: 'ok', origins: [...activeOrigins], estimates };
      },
    ),
  } satisfies typeof popupServices;
}

async function open(api = services()) {
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  await mountPopup(api);
  return api;
}

function fill() {
  input('company', '  Acme  ');
  input('location', 'London, UK (Hybrid) · 2 days ago');
}

test('typing and switching do not search, and Places results are remembered across popup close and reopen on the same listing', async () => {
  const listing: InferredListing = {
    company: 'Acme',
    location: 'London, UK',
    workplaceType: 'Hybrid',
    sourceKey: 'linkedin:42',
    source: 'linkedin-dom',
  };
  const api = await open(services(null, listing));
  press('ai');
  input('clue', 'My team');
  press('places');
  expect(api.findPlaces).not.toHaveBeenCalled();
  expect(api.beginResearch).not.toHaveBeenCalled();

  press('submit');
  await settle();
  expect(api.findPlaces).toHaveBeenCalledWith('Acme', 'London, UK');
  expect(api.beginResearch).not.toHaveBeenCalled();
  const links = [...document.querySelectorAll<HTMLAnchorElement>('article a')];
  expect(links.map((link) => new URL(link.href).searchParams.get('query_place_id'))).toEqual(['west', 'east']);
  for (const link of links) {
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
  }

  // Reopen popup on the same listing (e.g. after clicking View in Maps): remembers results without re-calling Places!
  await open(api);
  await settle();
  expect(document.querySelectorAll('article')).toHaveLength(2);
  expect(document.body.textContent).toContain('1 High St, London');
  expect(document.body.textContent).toContain('5 Low St');
  expect(api.findPlaces).toHaveBeenCalledTimes(1);

  // Opening a different listing clears the remembered results
  api.detectListing.mockResolvedValue({
    company: 'NextCo',
    location: 'Manchester, UK',
    workplaceType: 'On-site',
    sourceKey: 'linkedin:99',
    source: 'linkedin-dom',
  });
  await open(api);
  await settle();
  expect(field('company').value).toBe('NextCo');
  expect(document.querySelectorAll('article')).toHaveLength(0);
  expect(api.findPlaces).toHaveBeenCalledTimes(1);
});

test('a missing key offers settings and a working Maps search without AI', async () => {
  const api = await open();
  api.findPlaces.mockResolvedValue(null);
  fill();
  press('submit');
  await settle();
  expect(field('fallback').hidden).toBe(false);
  expect(field('fallback').getAttribute('href')).toBe('https://www.google.com/maps/search/?api=1&query=Acme%20office%2C%20London%2C%20UK');
  document.querySelector<HTMLButtonElement>('#output button')?.click();
  expect(api.openSettings).toHaveBeenCalledTimes(1);
  expect(api.beginResearch).not.toHaveBeenCalled();
});

test('only activating the AI button can begin research, with a saved ID before billing and remembered AI answer on reopen', async () => {
  const api = await open();
  fill();
  press('ai');
  input('provider', 'anthropic');
  input('clue', ' Near Paddington ');
  field('search').dispatchEvent(new Event('submit', { cancelable: true }));
  expect(api.beginResearch).not.toHaveBeenCalled();
  api.beginResearch.mockImplementation(async (_, id) => {
    expect((await api.restore())?.job).toBe(id);
    return id;
  });
  press('submit');
  press('submit');
  await settle();
  expect(api.findPlaces).not.toHaveBeenCalled();
  expect(api.beginResearch).toHaveBeenCalledTimes(1);
  expect(api.beginResearch).toHaveBeenCalledWith(
    { company: 'Acme', location: 'London, UK', clue: 'Near Paddington', provider: 'anthropic' },
    expect.any(String),
  );
  expect(document.querySelector('a[href="https://acme.example/office"]')).not.toBeNull();

  // Reopen remembers the completed AI answer directly without re-billing or re-polling
  await open(api);
  await settle();
  expect(api.beginResearch).toHaveBeenCalledTimes(1);
  expect(api.checkResearch).toHaveBeenCalledTimes(1);
  expect(field('output').textContent).toContain('A company office.');

  press('clear');
  await open(api);
  expect(field('company').value).toBe('');
  expect(document.querySelectorAll('article')).toHaveLength(0);
});

test('a stale result cannot overwrite another search or inject markup', async () => {
  const api = await open();
  let finish: (value: Office[]) => void = () => {};
  api.findPlaces.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  fill();
  press('submit');
  input('company', 'Other');
  api.findPlaces.mockResolvedValue([{ ...first, name: '<img src="bad">' }]);
  press('submit');
  await settle();
  finish([first]);
  await settle();
  expect(field('output').textContent).toContain('<img');
  expect(field('output').textContent).not.toContain('Acme West');
  expect(field('output').querySelector('img')).toBeNull();
});

test.each(['Remote', 'Fully remote', 'United Kingdom (Remote)'])('no lookup for %s', async (value) => {
  const api = await open();
  fill();
  input('location', value);
  press('submit');
  press('ai');
  press('submit');
  expect(field('notice').hidden).toBe(false);
  expect(api.findPlaces).not.toHaveBeenCalled();
  expect(api.beginResearch).not.toHaveBeenCalled();
});

test('auto-fills company and location from active tab without triggering any paid lookup', async () => {
  const detected: InferredListing = {
    company: 'Monzo',
    location: 'London, England, United Kingdom',
    workplaceType: 'Hybrid',
    sourceKey: 'linkedin:12345',
    source: 'linkedin-dom',
  };
  const api = await open(services(null, detected));

  expect(field('company').value).toBe('Monzo');
  expect(field('location').value).toBe('London, England, United Kingdom');
  expect(field('privacy').textContent).toBe('Filled from active tab.');
  expect(field('fallback').hidden).toBe(false);
  expect(api.findPlaces).not.toHaveBeenCalled();
  expect(api.beginResearch).not.toHaveBeenCalled();
  expect(await api.restore()).toMatchObject({ company: 'Monzo', location: 'London, England, United Kingdom', sourceKey: 'linkedin:12345' });
});

test('preserves manual edits and in-flight AI resume when reopening on the same listing', async () => {
  const detected: InferredListing = {
    company: 'Monzo',
    location: 'London, UK',
    workplaceType: null,
    sourceKey: 'linkedin:12345',
    source: 'linkedin-dom',
  };
  const draft: Draft = {
    company: 'Monzo Bank',
    location: 'EC2A, London',
    provider: 'openai',
    clue: 'Finsbury Square',
    mode: 'ai',
    job: 'job-99',
    sourceKey: 'linkedin:12345',
  };
  const api = await open(services(draft, detected));
  await settle();

  expect(field('company').value).toBe('Monzo Bank');
  expect(field('location').value).toBe('EC2A, London');
  expect(field('clue').value).toBe('Finsbury Square');
  expect(api.checkResearch).toHaveBeenCalledWith('job-99');
  expect(api.beginResearch).not.toHaveBeenCalled();
});

test('replaces the previous draft when opening on a different job listing while preserving mode and provider', async () => {
  const draft: Draft = {
    company: 'OldCo',
    location: 'Paris, France',
    provider: 'anthropic',
    clue: 'Old clue',
    mode: 'ai',
    job: 'old-job',
    sourceKey: 'linkedin:111',
    placesOffices: [first],
  };
  const nextListing: InferredListing = {
    company: 'NewCo',
    location: 'Dublin, Ireland',
    workplaceType: 'On-site',
    sourceKey: 'linkedin:222',
    source: 'linkedin-dom',
  };
  const api = await open(services(draft, nextListing));
  await settle();

  expect(field('company').value).toBe('NewCo');
  expect(field('location').value).toBe('Dublin, Ireland');
  expect(field('clue').value).toBe('');
  expect(field('provider').value).toBe('anthropic');
  expect(field('ai').getAttribute('aria-pressed')).toBe('true');
  expect(api.checkResearch).not.toHaveBeenCalled();
  expect(api.beginResearch).not.toHaveBeenCalled();
  expect(await api.restore()).toMatchObject({ sourceKey: 'linkedin:222', job: null, placesOffices: null });
});

test('handles partial detection by showing a notice and focusing the missing field', async () => {
  const onlyCompany: InferredListing = {
    company: 'Stripe',
    location: null,
    workplaceType: null,
    sourceKey: 'linkedin:501',
    source: 'meta',
  };
  await open(services(null, onlyCompany));
  expect(field('company').value).toBe('Stripe');
  expect(field('location').value).toBe('');
  expect(field('notice').hidden).toBe(false);
  expect(document.activeElement).toBe(field('location'));

  const onlyLocation: InferredListing = {
    company: null,
    location: 'Edinburgh, UK',
    workplaceType: null,
    sourceKey: 'linkedin:502',
    source: 'linkedin-dom',
  };
  await open(services(null, onlyLocation));
  expect(field('company').value).toBe('');
  expect(field('location').value).toBe('Edinburgh, UK');
  expect(field('notice').hidden).toBe(false);
  expect(document.activeElement).toBe(field('company'));
});

test('surfaces a remote-role notice when a remote listing is detected', async () => {
  const remoteListing: InferredListing = {
    company: 'GitLab',
    location: 'United Kingdom (Remote)',
    workplaceType: 'Remote',
    sourceKey: 'linkedin:700',
    source: 'linkedin-dom',
  };
  const api = await open(services(null, remoteListing));

  expect(field('company').value).toBe('GitLab');
  expect(field('location').value).toBe('United Kingdom (Remote)');
  expect(field('notice').hidden).toBe(false);
  expect(field('notice').textContent).toBe('Remote role detected on this page. Enter an office location to look for a workplace.');
  expect(field('fallback').hidden).toBe(true);
  expect(api.findPlaces).not.toHaveBeenCalled();
});

test('falls back cleanly to existing draft or empty form when detection fails or returns null', async () => {
  const draft: Draft = {
    company: 'SavedCo',
    location: 'Leeds, UK',
    provider: 'openai',
    clue: '',
    mode: 'places',
    job: null,
    sourceKey: 'https://jobs.example/1',
  };
  const failing = services(draft, null);
  failing.detectListing.mockRejectedValue(new Error('Cannot access chrome:// tab'));
  await open(failing);

  expect(field('company').value).toBe('SavedCo');
  expect(field('location').value).toBe('Leeds, UK');

  await open(services(null, null));
  expect(field('company').value).toBe('');
  expect(field('privacy').textContent).toBe('Reads the active tab only when opened.');
});

test('shows a Settings button when AI research reports a missing provider key', async () => {
  const api = await open();
  api.beginResearch.mockRejectedValue(new Error('Add your OpenAI API key in Settings to use AI research.'));
  fill();
  press('ai');
  press('submit');
  await settle();

  expect(field('output').textContent).toContain('Add your OpenAI API key in Settings');
  document.querySelector<HTMLButtonElement>('#output button')?.click();
  expect(api.openSettings).toHaveBeenCalledTimes(1);
  expect((await api.restore())?.job).toBeNull();
});

test('editing clue or clicking Clear invalidates an in-flight AI lookup while clue edits keep ready Places results', async () => {
  const api = await open();
  fill();
  press('submit');
  await settle();
  expect(document.querySelectorAll('article')).toHaveLength(2);

  let finishCheck: (value: Answer | null) => void = () => {};
  api.checkResearch.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve; }));

  press('ai');
  press('submit');
  await settle();
  expect(field('submit').disabled).toBe(true);

  input('clue', 'Updated team clue');
  expect(field('submit').disabled).toBe(false);
  expect((await api.restore())?.job).toBeNull();

  finishCheck(answer);
  await settle();
  expect(field('output').textContent).toBe('');

  press('places');
  expect(document.querySelectorAll('article')).toHaveLength(2);

  let finishAfterClear: (value: Answer | null) => void = () => {};
  api.checkResearch.mockImplementationOnce(() => new Promise((resolve) => { finishAfterClear = resolve; }));
  press('ai');
  press('submit');
  await settle();
  press('clear');
  finishAfterClear(answer);
  await settle();
  expect(field('output').textContent).toBe('');
});

test('groups travel times by labeled origin with independent per-origin default modes and multi-select pickers', async () => {
  const api = await open(
    services(null, null, {
      commuteOrigins: [
        { id: 'home', label: 'Home', address: 'SW1A 1AA', placeId: 'ChIJ-home', modes: ['train'] },
        { id: 'gym', label: 'Gym', address: 'E1 6AN', placeId: null, modes: ['bikeshare'] },
      ],
    }),
  );
  expect(api.fetchCommutes).not.toHaveBeenCalled();

  fill();
  press('submit');
  await settle();
  await settle();

  expect(api.fetchCommutes).toHaveBeenCalledTimes(1);
  const firstCardGroups = [...document.querySelectorAll('article:first-of-type .commute-origin-group')];
  expect(firstCardGroups).toHaveLength(2);
  expect(firstCardGroups[0]?.textContent).toContain('Home');
  expect(firstCardGroups[0]?.querySelector('summary')?.textContent).toBe('Train');
  expect(firstCardGroups[0]?.textContent).toContain('20 min · 4.2 km ↗');
  expect(firstCardGroups[1]?.textContent).toContain('Gym');
  expect(firstCardGroups[1]?.querySelector('summary')?.textContent).toBe('Bikeshare');
  expect(firstCardGroups[1]?.textContent).toContain('~20 min · 2.1 km (est.) ↗');

  // Toggle Bike on ONLY for Home via Home's own multi-select dropdown; Gym stays Bikeshare
  const homeBikeCheckbox = document.querySelector<HTMLInputElement>(
    'article:first-of-type [data-origin-id="home"] .mode-menu input[value="bike"]',
  )!;
  homeBikeCheckbox.click();
  await settle();
  await settle();

  expect(api.fetchCommutes).toHaveBeenCalledTimes(2);
  const updatedHomeGroup = document.querySelector('article:first-of-type [data-origin-id="home"]')!;
  const updatedGymGroup = document.querySelector('article:first-of-type [data-origin-id="gym"]')!;
  expect(updatedHomeGroup.querySelector('summary')?.textContent).toBe('Train, Bike');
  expect(updatedHomeGroup.querySelectorAll('.commute-mode-item')).toHaveLength(2);
  expect(updatedHomeGroup.textContent).toContain('18 min · 4.2 km ↗');
  expect(updatedGymGroup.querySelector('summary')?.textContent).toBe('Bikeshare');
  expect(updatedGymGroup.querySelectorAll('.commute-mode-item')).toHaveLength(1);
});

test('shows inline vault unlock bar when locked and header Lock button when unlocked', async () => {
  const api = await open(services(null, null, { vaultStatus: 'locked' }));
  expect(field('vault-bar').hidden).toBe(false);
  expect(field('lock').hidden).toBe(true);

  fill();
  press('submit');
  await settle();
  expect(api.findPlaces).not.toHaveBeenCalled();
  expect(field('output').textContent).toContain('Unlock your API key vault');

  field('vault-passphrase').value = 'wrong-pass';
  field('vault-bar').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(field('vault-error').hidden).toBe(false);

  field('vault-passphrase').value = 'open-sesame';
  field('vault-bar').dispatchEvent(new Event('submit', { cancelable: true }));
  await settle();
  expect(field('vault-bar').hidden).toBe(true);
  expect(field('lock').hidden).toBe(false);

  press('submit');
  await settle();
  expect(api.findPlaces).toHaveBeenCalledTimes(1);

  press('lock');
  await settle();
  expect(api.lockVault).toHaveBeenCalledTimes(1);
  expect(field('vault-bar').hidden).toBe(false);
  expect(field('lock').hidden).toBe(true);
});

test('automatically finds offices on a newly detected non-remote listing when a Places key is configured, and skips remote, locked, AI-mode, or reopened listings', async () => {
  const listing: InferredListing = {
    company: 'Monzo',
    location: 'London, England, United Kingdom',
    workplaceType: 'Hybrid',
    sourceKey: 'linkedin:888',
    source: 'linkedin-dom',
  };

  // Configured key + fresh non-remote listing in Places mode -> auto-searches once
  const api = await open(services(null, listing, { hasPlacesKey: true }));
  await settle();
  expect(api.findPlaces).toHaveBeenCalledTimes(1);
  expect(api.findPlaces).toHaveBeenCalledWith('Monzo', 'London, England, United Kingdom');
  expect(document.querySelectorAll('article')).toHaveLength(2);

  // Reopening on the same listing restores cached offices without searching again
  await open(api);
  await settle();
  expect(api.findPlaces).toHaveBeenCalledTimes(1);
  expect(document.querySelectorAll('article')).toHaveLength(2);

  // Remote listing -> never auto-searches
  const remoteApi = await open(
    services(null, { ...listing, location: 'United Kingdom (Remote)', workplaceType: 'Remote', sourceKey: 'linkedin:889' }, { hasPlacesKey: true }),
  );
  await settle();
  expect(remoteApi.findPlaces).not.toHaveBeenCalled();

  // Locked vault -> never auto-searches
  const lockedApi = await open(services(null, { ...listing, sourceKey: 'linkedin:890' }, { hasPlacesKey: true, vaultStatus: 'locked' }));
  await settle();
  expect(lockedApi.findPlaces).not.toHaveBeenCalled();

  // Previous draft in AI mode -> never auto-searches Places or AI
  const aiDraft: Draft = {
    company: 'OldCo',
    location: 'London, UK',
    provider: 'openai',
    clue: '',
    mode: 'ai',
    job: null,
    sourceKey: 'linkedin:800',
  };
  const aiApi = await open(services(aiDraft, { ...listing, sourceKey: 'linkedin:891' }, { hasPlacesKey: true }));
  await settle();
  expect(aiApi.findPlaces).not.toHaveBeenCalled();
  expect(aiApi.beginResearch).not.toHaveBeenCalled();
});
