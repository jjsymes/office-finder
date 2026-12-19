/** @jest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PLACES_ORIGIN, ROUTES_ORIGIN } from '../../src/shared/permissions';
import { AI_PROVIDERS } from '../../src/shared/providers';
import { createFakeStorageArea } from '../helpers/fake-storage-area';

const html = readFileSync(join(__dirname, '../../src/options/options.html'), 'utf8');
const field = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function openOptions(
  granted: boolean,
  initialLocal?: Record<string, unknown>,
  initialSession?: Record<string, unknown>,
) {
  const local = createFakeStorageArea(initialLocal);
  const session = createFakeStorageArea(initialSession);
  const permissions = {
    request: jest.fn(async () => granted),
    contains: jest.fn(async () => granted),
    remove: jest.fn(async () => true),
  };
  document.body.innerHTML = new DOMParser().parseFromString(html, 'text/html').body.innerHTML;
  Object.defineProperty(globalThis, 'chrome', {
    configurable: true,
    value: { storage: { local, session }, permissions },
  });
  jest.resetModules();
  await import('../../src/options/options');
  await settle();
  return { permissions, local, session };
}

test('saving Google Places key requests its optional host grant and removal drops both key and permission', async () => {
  const { permissions, local } = await openOptions(true);
  field('places-key').value = '  example-key  ';
  field('submit').click();
  await settle();

  expect(permissions.request).toHaveBeenCalledWith({ origins: [PLACES_ORIGIN] });
  expect(local.items.get('settings:placesApiKey')).toBe('example-key');
  expect(field('places-key').value).toBe('');
  expect(document.body.textContent).not.toContain('example-key');

  field('remove-key').click();
  await settle();
  expect(permissions.remove).toHaveBeenCalledWith({ origins: [PLACES_ORIGIN] });
  expect(local.items.size).toBe(0);
});

test.each([
  ['openai', AI_PROVIDERS.openai],
  ['anthropic', AI_PROVIDERS.anthropic],
  ['gemini', AI_PROVIDERS.gemini],
] as const)('saving and removing %s key manages its specific optional host origin and storage key', async (provider, info) => {
  const { permissions, local } = await openOptions(true);
  field(`${provider}-key`).value = `  ${provider}-secret  `;
  field(`${provider}-submit`).click();
  await settle();

  expect(permissions.request).toHaveBeenCalledWith({ origins: [info.origin] });
  expect(local.items.get(info.storageKey)).toBe(`${provider}-secret`);
  expect(field(`${provider}-key`).value).toBe('');
  expect(document.body.textContent).not.toContain(`${provider}-secret`);
  expect(field(`${provider}-state`).textContent).toBe('Key saved');

  field(`${provider}-remove`).click();
  await settle();
  expect(permissions.remove).toHaveBeenCalledWith({ origins: [info.origin] });
  expect(local.items.size).toBe(0);
  expect(field(`${provider}-state`).textContent).toBe('No key saved');
});

test('declining access saves nothing and gives the user a reason for Places, Routes, and AI providers', async () => {
  const { local } = await openOptions(false);

  field('places-key').value = 'places-secret';
  field('submit').click();
  await settle();
  expect(local.items.size).toBe(0);
  expect(field('status').textContent).toContain('declined');

  field('commute-origin').value = 'SW1A 1AA';
  field('commute-save').click();
  await settle();
  expect(local.items.size).toBe(0);
  expect(field('status').textContent).toContain('Google Routes');
  expect(field('status').textContent).toContain('declined');

  field('openai-key').value = 'openai-secret';
  field('openai-submit').click();
  await settle();
  expect(local.items.size).toBe(0);
  expect(field('status').textContent).toContain('OpenAI');
  expect(field('status').textContent).toContain('declined');
});

test('adds multiple labeled origins, supports Google Places autocomplete selection, saves multi-select modes, and removes origins', async () => {
  const originalFetch = globalThis.fetch;
  const fetchMock = jest.fn(async () => ({
    ok: true,
    json: async () => ({
      suggestions: [
        { placePrediction: { placeId: 'ChIJ-clapham', text: { text: 'Clapham Junction Station, London, UK' } } },
      ],
    }),
  }));
  globalThis.fetch = fetchMock as unknown as typeof fetch;

  try {
    const { permissions, local } = await openOptions(true, { 'settings:placesApiKey': 'AIza-key' });

    // Choose per-origin default modes for Home (Train + Bike)
    const bikeBox = document.querySelector<HTMLInputElement>('#commute-modes input[value="bike"]')!;
    bikeBox.click();

    // Autocomplete typing -> wait past 350ms debounce
    field('commute-label').value = 'Home';
    field('commute-origin').value = 'Clapham';
    field('commute-origin').dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 420));

    const suggestionBtn = document.querySelector<HTMLButtonElement>('#commute-suggestions button');
    expect(suggestionBtn?.textContent).toBe('Clapham Junction Station, London, UK');
    suggestionBtn!.click();
    expect(field('commute-valid').hidden).toBe(false);

    field('commute-save').click();
    await settle();

    expect(permissions.request).toHaveBeenCalledWith({ origins: [ROUTES_ORIGIN] });
    expect(local.items.get('settings:commuteOrigins')).toEqual([
      expect.objectContaining({
        label: 'Home',
        address: 'Clapham Junction Station, London, UK',
        placeId: 'ChIJ-clapham',
        modes: ['train', 'bike'],
      }),
    ]);

    // Add a second labeled origin with different default modes and edit its modes inline
    field('commute-label').value = 'Gym';
    field('commute-origin').value = 'Shoreditch High St, London';
    field('commute-save').click();
    await settle();

    const gymWalkBox = document.querySelector<HTMLInputElement>(
      '[aria-label="Default transport modes for Gym"] input[value="walk"]',
    )!;
    gymWalkBox.click();
    await settle();

    expect(local.items.get('settings:commuteOrigins')).toEqual([
      expect.objectContaining({ label: 'Home', modes: ['train', 'bike'] }),
      expect.objectContaining({ label: 'Gym', modes: ['train', 'bike', 'walk'] }),
    ]);

    const listItems = [...document.querySelectorAll('#commute-list li')];
    expect(listItems).toHaveLength(2);
    expect(document.querySelector('#commute-list')?.textContent).toContain('Home');
    expect(document.querySelector('#commute-list')?.textContent).toContain('Verified');
    expect(document.querySelector('#commute-list')?.textContent).toContain('Gym');
    expect(field('commute-state').textContent).toBe('2 starting locations saved (max 5)');

    // Removing the first keeps Routes permission; removing the last revokes it
    document.querySelector<HTMLButtonElement>('button[aria-label="Remove Home"]')?.click();
    await settle();
    expect(permissions.remove).not.toHaveBeenCalledWith({ origins: [ROUTES_ORIGIN] });
    expect(document.querySelectorAll('#commute-list li')).toHaveLength(1);

    document.querySelector<HTMLButtonElement>('button[aria-label="Remove Gym"]')?.click();
    await settle();
    expect(permissions.remove).toHaveBeenCalledWith({ origins: [ROUTES_ORIGIN] });
    expect(local.items.has('settings:commuteOrigins')).toBe(false);
    expect(field('commute-state').textContent).toBe('No starting locations saved');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('renders external HTTPS setup links for Google Places, Routes, OpenAI, Anthropic, and Google Gemini', async () => {
  await openOptions(true);

  const links = [...document.querySelectorAll<HTMLAnchorElement>('a[href]')];
  const hrefs = links.map((link) => link.getAttribute('href'));

  const expectedLinks = [
    'https://console.cloud.google.com/apis/library/places.googleapis.com',
    'https://console.cloud.google.com/apis/library/routes.googleapis.com',
    'https://developers.google.com/maps/documentation/places/web-service/get-api-key',
    'https://console.cloud.google.com/apis/credentials',
    'https://console.cloud.google.com/apis/api/places.googleapis.com/quotas',
    'https://console.cloud.google.com/apis/api/routes.googleapis.com/quotas',
    'https://platform.openai.com/api-keys',
    'https://platform.openai.com/settings/organization/limits',
    'https://platform.claude.com/settings/keys',
    'https://platform.claude.com/settings/limits',
    'https://aistudio.google.com/apikey',
  ];

  expect(hrefs).toEqual(expect.arrayContaining(expectedLinks));
  for (const link of links) {
    expect(link.getAttribute('href')).toMatch(/^https:\/\//);
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  }
});

test('documents Google Places API key restriction settings for Chrome extensions', async () => {
  await openOptions(true);

  const text = document.body.textContent ?? '';
  expect(text).toContain('API restrictions');
  expect(text).toContain('Restrict key');
  expect(text).toContain('Places API (New)');
  expect(text).toContain('places.googleapis.com');
  expect(text).toContain('routes.googleapis.com');
  expect(text).toContain('Select API restrictions');
  expect(text).toContain('Application restrictions');
  expect(text).toContain('None');
  expect(text).toContain('chrome-extension://');
});
