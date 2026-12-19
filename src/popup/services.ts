import { createSettingsStore, type VaultStatus } from '../background/storage.js';
import type { CommuteOrigin } from '../core/commute.js';
import type { Office } from '../core/office.js';
import { PLACES_ORIGIN } from '../shared/permissions.js';
import { searchOffices } from '../sources/places.js';
import type { RouteDestination } from '../sources/routes.js';
import { fetchOriginCommutes, type CommuteLookupResult } from './commute-service.js';
import { clearDraft, restoreDraft, saveDraft, type Draft, type Mode } from './draft.js';
import { beginResearch, checkResearch } from './research.js';
import { detectActiveTabListing } from './tab-listing.js';

export type { CommuteLookupResult, Draft, Mode };

const PLACES_TIMEOUT_MS = 12_000;

function settingsStore() {
  return createSettingsStore(chrome.storage.local, chrome.storage.session);
}

export const popupServices = {
  beginResearch,
  checkResearch,
  openSettings: () => chrome.runtime.openOptionsPage(),

  vaultStatus: (): Promise<VaultStatus> => settingsStore().vaultStatus(),
  unlockVault: async (passphrase: string): Promise<void> => {
    await settingsStore().unlockVault(passphrase);
  },
  lockVault: (): Promise<void> => settingsStore().lockVault(),

  commuteOrigins: (): Promise<CommuteOrigin[]> => settingsStore().commuteOrigins(),

  async hasPlacesKey(): Promise<boolean> {
    const settings = settingsStore();
    if (await settings.isVaultLocked()) return false;
    const key = await settings.placesApiKey();
    return Boolean(key) && chrome.permissions.contains({ origins: [PLACES_ORIGIN] });
  },

  restore: restoreDraft,
  save: saveDraft,
  clear: clearDraft,
  detectListing: detectActiveTabListing,

  async findPlaces(company: string, location: string): Promise<Office[] | null> {
    const settings = settingsStore();
    const key = await settings.placesApiKey();
    if (!key || !(await chrome.permissions.contains({ origins: [PLACES_ORIGIN] }))) return null;
    return searchOffices(company, location, key, async (url, init) => {
      const response = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(PLACES_TIMEOUT_MS),
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Google Places request failed.');
      return response.json();
    });
  },

  fetchCommutes: (
    destinations: readonly RouteDestination[],
    origins: readonly CommuteOrigin[],
  ): Promise<CommuteLookupResult> => fetchOriginCommutes(settingsStore(), destinations, origins),
};
