import { syncAllTabs, syncTabAction } from './action-visibility.js';
import { createResearchController } from './research-jobs.js';
import {
  createSettingsStore,
  restrictStorageToTrustedContexts,
  VAULT_AUTO_LOCK_ALARM,
  VAULT_UNLOCKED_KEY,
} from './storage.js';
import { syncVaultAutoLockAlarm } from './vault-alarm.js';
import { isRecord } from '../sources/json.js';

function hardenStorage(): void {
  void restrictStorageToTrustedContexts(chrome.storage.local).catch(() => {});
  void restrictStorageToTrustedContexts(chrome.storage.session).catch(() => {});
}

function restoreVaultAlarm(): void {
  void chrome.storage.session
    .get(VAULT_UNLOCKED_KEY)
    .then((stored) => syncVaultAutoLockAlarm(chrome.alarms, chrome.storage.session, stored[VAULT_UNLOCKED_KEY]))
    .catch(() => {});
}

hardenStorage();
restoreVaultAlarm();

const controller = createResearchController({
  settings: createSettingsStore(chrome.storage.local, chrome.storage.session),
  sessionStorage: chrome.storage.session,
  hasOriginPermission: (origin) => chrome.permissions.contains({ origins: [origin] }),
});

chrome.runtime.onInstalled.addListener(() => {
  hardenStorage();
  restoreVaultAlarm();
  void syncAllTabs(chrome.action, chrome.tabs).catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  hardenStorage();
  restoreVaultAlarm();
  void syncAllTabs(chrome.action, chrome.tabs).catch(() => {});
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== 'session' || !(VAULT_UNLOCKED_KEY in changes)) return;
  void syncVaultAutoLockAlarm(
    chrome.alarms,
    chrome.storage.session,
    changes[VAULT_UNLOCKED_KEY]?.newValue,
  ).catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name !== VAULT_AUTO_LOCK_ALARM) return;
  void chrome.storage.session.remove(VAULT_UNLOCKED_KEY).catch(() => {});
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (changeInfo.url !== undefined || changeInfo.status === 'loading' || changeInfo.status === 'complete') {
    void syncTabAction(chrome.action, tabId, changeInfo.url ?? tab.url).catch(() => {});
  }
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then((tab) => syncTabAction(chrome.action, tabId, tab.url))
    .catch(() => {});
});

chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
  if (sender.id && sender.id !== chrome.runtime.id) return false;
  if (!isRecord(message) || typeof message.type !== 'string') return false;
  if (message.type !== 'research:start' && message.type !== 'research:status') return false;

  void (async () => {
    try {
      if (message.type === 'research:start') {
        sendResponse(await controller.start(message.query, message.requestId));
      } else {
        sendResponse(await controller.getStatus(message.id));
      }
    } catch {
      sendResponse({ status: 'error', message: 'AI research failed unexpectedly.' });
    }
  })();

  return true;
});
