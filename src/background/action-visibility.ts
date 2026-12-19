import { isSupportedJobPage } from '../shared/supported-pages.js';

export interface ActionVisibilityApi {
  enable(tabId?: number): Promise<void>;
  disable(tabId?: number): Promise<void>;
}

export interface TabLike {
  readonly id?: number | undefined;
  readonly url?: string | undefined;
}

export interface TabsQueryApi {
  query(queryInfo: chrome.tabs.QueryInfo): Promise<TabLike[]>;
}

export async function syncTabAction(
  action: ActionVisibilityApi,
  tabId: number,
  url: string | null | undefined,
): Promise<boolean> {
  const supported = isSupportedJobPage(url);
  if (supported) {
    await action.enable(tabId);
  } else {
    await action.disable(tabId);
  }
  return supported;
}

export async function syncAllTabs(action: ActionVisibilityApi, tabs: TabsQueryApi): Promise<void> {
  await action.disable();
  const openTabs = await tabs.query({});
  await Promise.all(
    openTabs.map(async (tab) => {
      if (typeof tab.id !== 'number') return;
      try {
        await syncTabAction(action, tab.id, tab.url);
      } catch {
        return;
      }
    }),
  );
}
