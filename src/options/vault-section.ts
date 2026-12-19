import {
  VAULT_AUTO_LOCK_OPTIONS,
  type SettingsStore,
  type VaultStatus,
} from '../background/storage.js';
import {
  MIN_PASSPHRASE_LENGTH,
  VaultUnlockError,
  type DerivedVaultKey,
} from '../core/vault-crypto.js';
import { elementById } from './dom.js';

export interface VaultSectionContext {
  settings: SettingsStore;
  getVaultStatus: () => VaultStatus;
  getDerivedKey: () => DerivedVaultKey | null;
  setDerivedKey: (key: DerivedVaultKey | null) => void;
  refreshAll: () => Promise<void>;
  announce: (message: string) => void;
}

const DEFAULT_FALLBACK_MINUTES = 60;

export function bindVaultSection(ctx: VaultSectionContext): () => Promise<void> {
  const stateLabel = elementById<HTMLElement>('vault-state');
  const setupPanel = elementById<HTMLElement>('vault-setup-panel');
  const lockedPanel = elementById<HTMLElement>('vault-locked-panel');
  const unlockedPanel = elementById<HTMLElement>('vault-unlocked-panel');
  const writeHint = elementById<HTMLElement>('vault-write-hint');

  const enableForm = elementById<HTMLFormElement>('vault-enable-form');
  const newPassphrase = elementById<HTMLInputElement>('vault-new-passphrase');
  const confirmPassphrase = elementById<HTMLInputElement>('vault-confirm-passphrase');
  const setupAutoLock = elementById<HTMLSelectElement>('vault-setup-autolock');

  const unlockForm = elementById<HTMLFormElement>('vault-unlock-form');
  const unlockPassphrase = elementById<HTMLInputElement>('vault-unlock-passphrase');
  const resetLocked = elementById<HTMLButtonElement>('vault-reset-locked');

  const activeAutoLock = elementById<HTMLSelectElement>('vault-active-autolock');
  const manageForm = elementById<HTMLFormElement>('vault-manage-form');
  const managePassphrase = elementById<HTMLInputElement>('vault-manage-passphrase');
  const lockButton = elementById<HTMLButtonElement>('vault-lock');
  const disableButton = elementById<HTMLButtonElement>('vault-disable');
  const resetUnlocked = elementById<HTMLButtonElement>('vault-reset-unlocked');

  for (const select of [setupAutoLock, activeAutoLock]) {
    for (const minutes of VAULT_AUTO_LOCK_OPTIONS) {
      select.add(new Option(autoLockLabel(minutes), String(minutes)));
    }
  }

  async function showVaultState(): Promise<void> {
    const status = ctx.getVaultStatus();
    const minutes = await ctx.settings.vaultAutoLockMinutes();
    setupAutoLock.value = String(minutes);
    activeAutoLock.value = String(minutes);

    setupPanel.hidden = status !== 'disabled';
    lockedPanel.hidden = status !== 'locked';
    unlockedPanel.hidden = status !== 'unlocked';
    writeHint.hidden = !(status === 'unlocked' && !ctx.getDerivedKey());
    stateLabel.textContent = formatVaultHeading(status, minutes);
  }

  enableForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const pass = newPassphrase.value;
    if (pass.length < MIN_PASSPHRASE_LENGTH) {
      return ctx.announce(`Use a passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters.`);
    }
    if (pass !== confirmPassphrase.value) return ctx.announce('Passphrases do not match.');

    const minutes = Number(setupAutoLock.value);
    void ctx.settings
      .enableVault(pass, Number.isFinite(minutes) ? minutes : DEFAULT_FALLBACK_MINUTES)
      .then(async (derived) => {
        ctx.setDerivedKey(derived);
        newPassphrase.value = '';
        confirmPassphrase.value = '';
        await ctx.refreshAll();
        ctx.announce('Passphrase vault enabled. Existing API keys are now encrypted on disk.');
      })
      .catch((error) => ctx.announce(error instanceof VaultUnlockError ? error.message : 'Could not enable vault.'));
  });

  unlockForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const pass = unlockPassphrase.value;
    if (!pass) return ctx.announce('Enter your vault passphrase.');
    void ctx.settings
      .unlockVault(pass)
      .then(async (derived) => {
        ctx.setDerivedKey(derived);
        unlockPassphrase.value = '';
        await ctx.refreshAll();
        ctx.announce('Vault unlocked.');
      })
      .catch((error) => ctx.announce(error instanceof VaultUnlockError ? error.message : 'Could not unlock vault.'));
  });

  manageForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const pass = managePassphrase.value;
    if (!pass) return ctx.announce('Enter your vault passphrase to authorize edits.');
    void ctx.settings
      .unlockVault(pass)
      .then(async (derived) => {
        ctx.setDerivedKey(derived);
        managePassphrase.value = '';
        await ctx.refreshAll();
        ctx.announce('Passphrase verified. You can now save or remove encrypted keys.');
      })
      .catch((error) => ctx.announce(error instanceof VaultUnlockError ? error.message : 'Incorrect passphrase.'));
  });

  activeAutoLock.addEventListener('change', () => {
    const minutes = Number(activeAutoLock.value);
    if (!Number.isFinite(minutes)) return;
    void ctx.settings
      .saveVaultAutoLockMinutes(minutes)
      .then(async () => {
        await ctx.refreshAll();
        ctx.announce('Vault auto-lock timer updated.');
      })
      .catch(() => ctx.announce('Could not update auto-lock timer.'));
  });

  lockButton.addEventListener('click', () => {
    void ctx.settings
      .lockVault()
      .then(async () => {
        ctx.setDerivedKey(null);
        await ctx.refreshAll();
        ctx.announce('Vault locked. Decrypted keys were cleared from RAM.');
      })
      .catch(() => ctx.announce('Could not lock vault.'));
  });

  disableButton.addEventListener('click', () => {
    const pass = managePassphrase.value;
    if (!pass) {
      managePassphrase.focus();
      return ctx.announce('Enter your vault passphrase above to disable the vault.');
    }
    void ctx.settings
      .disableVault(pass)
      .then(async () => {
        ctx.setDerivedKey(null);
        managePassphrase.value = '';
        await ctx.refreshAll();
        ctx.announce('Passphrase vault disabled. Keys were restored to local Chrome storage.');
      })
      .catch((error) => ctx.announce(error instanceof VaultUnlockError ? error.message : 'Could not disable vault.'));
  });

  const handleReset = (): void => {
    void ctx.settings
      .resetVault()
      .then(async () => {
        ctx.setDerivedKey(null);
        unlockPassphrase.value = '';
        managePassphrase.value = '';
        await ctx.refreshAll();
        ctx.announce('Vault reset and saved API keys cleared.');
      })
      .catch(() => ctx.announce('Could not reset vault.'));
  };
  resetLocked.addEventListener('click', handleReset);
  resetUnlocked.addEventListener('click', handleReset);

  return showVaultState;
}

function formatVaultHeading(status: VaultStatus, minutes: number): string {
  if (status === 'disabled') return 'Vault disabled (keys are stored unencrypted in local Chrome storage)';
  if (status === 'locked') return 'Vault locked';
  const timerDetail = minutes > 0 ? `auto-locks after ${autoLockLabel(minutes).toLowerCase()}` : 'locks when Chrome closes';
  return `Vault unlocked (${timerDetail})`;
}

function autoLockLabel(minutes: number): string {
  if (minutes === 0) return 'When Chrome closes (off)';
  if (minutes === 60) return '1 hour';
  if (minutes % 60 === 0) return `${minutes / 60} hours`;
  return `${minutes} minutes`;
}
