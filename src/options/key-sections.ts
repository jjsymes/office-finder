import {
  VaultWriteKeyRequiredError,
  type SettingsStore,
  type VaultStatus,
} from '../background/storage.js';
import type { DerivedVaultKey } from '../core/vault-crypto.js';
import { PLACES_ORIGIN } from '../shared/permissions.js';
import { AI_PROVIDERS, type Provider } from '../shared/providers.js';
import { elementById } from './dom.js';

export interface KeySectionContext {
  settings: SettingsStore;
  getVaultStatus: () => VaultStatus;
  getDerivedKey: () => DerivedVaultKey | null;
  refreshAll: () => Promise<void>;
  announce: (message: string) => void;
}

interface KeySectionSpec {
  label: string;
  origin: string;
  formId: string;
  inputId: string;
  removeId: string;
  stateId: string;
  readKey: () => Promise<string | null>;
  saveKey: (key: string | null, derived?: DerivedVaultKey) => Promise<void>;
}

export function bindKeySections(ctx: KeySectionContext): Array<() => Promise<void>> {
  const specs = buildKeySectionSpecs(ctx.settings);
  return specs.map((spec) => bindSingleKeySection(spec, ctx));
}

function buildKeySectionSpecs(settings: SettingsStore): KeySectionSpec[] {
  const providerSpecs: KeySectionSpec[] = (Object.keys(AI_PROVIDERS) as Provider[]).map((provider) => ({
    label: AI_PROVIDERS[provider].label,
    origin: AI_PROVIDERS[provider].origin,
    formId: `${provider}-form`,
    inputId: `${provider}-key`,
    removeId: `${provider}-remove`,
    stateId: `${provider}-state`,
    readKey: () => settings.providerApiKey(provider),
    saveKey: (key, derived) => settings.saveProviderApiKey(provider, key, derived),
  }));

  return [
    {
      label: 'Google Maps',
      origin: PLACES_ORIGIN,
      formId: 'places-form',
      inputId: 'places-key',
      removeId: 'remove-key',
      stateId: 'key-state',
      readKey: () => settings.placesApiKey(),
      saveKey: (key, derived) => settings.savePlacesApiKey(key, derived),
    },
    ...providerSpecs,
  ];
}

function bindSingleKeySection(spec: KeySectionSpec, ctx: KeySectionContext): () => Promise<void> {
  const form = elementById<HTMLFormElement>(spec.formId);
  const keyInput = elementById<HTMLInputElement>(spec.inputId);
  const keyState = elementById<HTMLElement>(spec.stateId);
  const removeButton = elementById<HTMLButtonElement>(spec.removeId);

  async function showKeyState(): Promise<void> {
    if (ctx.getVaultStatus() === 'locked') {
      keyState.textContent = 'Vault locked';
      removeButton.disabled = true;
      return;
    }
    const hasKey = (await spec.readKey()) !== null;
    const granted = hasKey && (await chrome.permissions.contains({ origins: [spec.origin] }));
    keyState.textContent = !hasKey ? 'No key saved' : granted ? 'Key saved' : 'Save the key again to grant access';
    removeButton.disabled = !hasKey;
  }

  function ensureVaultWritable(action: 'saving' | 'removing'): boolean {
    const status = ctx.getVaultStatus();
    if (status === 'locked') {
      elementById<HTMLInputElement>('vault-unlock-passphrase').focus();
      ctx.announce(`Unlock your vault below before ${action} API keys.`);
      return false;
    }
    if (status === 'unlocked' && !ctx.getDerivedKey()) {
      elementById<HTMLInputElement>('vault-manage-passphrase').focus();
      ctx.announce(`Confirm your vault passphrase below before ${action} encrypted keys.`);
      return false;
    }
    return true;
  }

  async function saveKey(): Promise<void> {
    const key = keyInput.value.trim();
    if (!key) return ctx.announce('Enter an API key first.');
    if (!ensureVaultWritable('saving')) return;
    // Must be the first await: Chrome only shows the permission prompt during the click's user gesture.
    const granted = await chrome.permissions.request({ origins: [spec.origin] });
    if (!granted) {
      return ctx.announce(`Permission to contact ${spec.label} was declined, so the key was not saved.`);
    }

    await spec.saveKey(key, ctx.getDerivedKey() ?? undefined);
    keyInput.value = '';
    await ctx.refreshAll();
    ctx.announce(`${spec.label} key saved.`);
  }

  async function removeKey(): Promise<void> {
    if (!ensureVaultWritable('removing')) return;
    await spec.saveKey(null, ctx.getDerivedKey() ?? undefined);
    await chrome.permissions.remove({ origins: [spec.origin] });
    await ctx.refreshAll();
    ctx.announce(`${spec.label} key removed.`);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void saveKey().catch(async (error) => {
      if (error instanceof VaultWriteKeyRequiredError) {
        await ctx.refreshAll();
        return ctx.announce(error.message);
      }
      ctx.announce(`Could not save the ${spec.label} key. Check Chrome permissions.`);
    });
  });

  removeButton.addEventListener('click', () => {
    void removeKey().catch(async (error) => {
      if (error instanceof VaultWriteKeyRequiredError) {
        await ctx.refreshAll();
        return ctx.announce(error.message);
      }
      ctx.announce(`Could not remove the ${spec.label} key or permission.`);
    });
  });

  return showKeyState;
}
