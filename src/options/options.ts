import { createSettingsStore, type VaultStatus } from '../background/storage.js';
import type { DerivedVaultKey } from '../core/vault-crypto.js';
import { bindCommuteSection } from './commute-section.js';
import { elementById } from './dom.js';
import { bindKeySections } from './key-sections.js';
import { bindVaultSection } from './vault-section.js';

const settings = createSettingsStore(chrome.storage.local, chrome.storage.session);
const status = elementById<HTMLElement>('status');

let currentVaultStatus: VaultStatus = 'disabled';
let derivedVaultKey: DerivedVaultKey | null = null;
const refreshCallbacks: Array<() => Promise<void>> = [];

function announce(message: string): void {
  status.textContent = message;
}

async function refreshAll(): Promise<void> {
  currentVaultStatus = await settings.vaultStatus();
  if (currentVaultStatus !== 'unlocked') derivedVaultKey = null;
  await Promise.all(refreshCallbacks.map((refresh) => refresh()));
}

refreshCallbacks.push(
  ...bindKeySections({
    settings,
    getVaultStatus: () => currentVaultStatus,
    getDerivedKey: () => derivedVaultKey,
    refreshAll,
    announce,
  }),
  bindCommuteSection({ settings, announce }),
  bindVaultSection({
    settings,
    getVaultStatus: () => currentVaultStatus,
    getDerivedKey: () => derivedVaultKey,
    setDerivedKey: (key) => {
      derivedVaultKey = key;
    },
    refreshAll,
    announce,
  }),
);

void refreshAll();
