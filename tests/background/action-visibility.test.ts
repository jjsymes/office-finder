import { syncAllTabs, syncTabAction, type ActionVisibilityApi, type TabsQueryApi } from '../../src/background/action-visibility';
import { isSupportedJobPage } from '../../src/shared/supported-pages';

function createFakeAction(): {
  api: ActionVisibilityApi;
  enabled: Array<number | undefined>;
  disabled: Array<number | undefined>;
} {
  const enabled: Array<number | undefined> = [];
  const disabled: Array<number | undefined> = [];
  return {
    enabled,
    disabled,
    api: {
      enable: async (tabId?: number) => {
        enabled.push(tabId);
      },
      disable: async (tabId?: number) => {
        disabled.push(tabId);
      },
    },
  };
}

describe('isSupportedJobPage', () => {
  it.each([
    'https://www.linkedin.com/jobs/view/4341596129/',
    'https://uk.linkedin.com/jobs/view/senior-devops-engineer-4341596129?refId=abc',
    'https://www.linkedin.com/jobs/search/?currentJobId=123',
    'https://www.linkedin.com/jobs/collections/recommended/',
    'https://www.linkedin.com/jobs/search-results/?keywords=devops',
    'https://www.linkedin.com/jobs/recommended/',
    'https://www.linkedin.com/jobs/explore/',
    'https://www.linkedin.com/jobs/software-engineer-jobs-london',
    'https://www.linkedin.com/jobs/expedia-jobs',
    'https://www.linkedin.com/jobs/?currentJobId=999',
    'https://www.linkedin.com/company/expediagroup/jobs/?currentJobId=4489805344',
    'https://www.linkedin.com/school/mit/jobs/?currentJobId=112233',
    'https://www.linkedin.com/my-items/saved-jobs/?currentJobId=4489805344',
    'https://www.linkedin.com/jobs-tracker/?selectedJobId=4489805344',
  ])('returns true for supported LinkedIn job page %s', (url) => {
    expect(isSupportedJobPage(url)).toBe(true);
  });

  it.each([
    'https://www.linkedin.com/jobs/',
    'https://www.linkedin.com/jobs',
    'https://www.linkedin.com/jobs/?currentJobId=',
    'https://www.linkedin.com/jobs/?currentJobId=not-a-number',
    'https://www.linkedin.com/company/expediagroup/jobs/',
    'https://www.linkedin.com/my-items/saved-jobs/',
    'https://www.linkedin.com/feed/',
    'https://www.linkedin.com/in/someone/',
    'https://www.linkedin.com/messaging/',
    'https://example.com/',
    'https://www.google.com/',
    'chrome://extensions/',
    'not a url',
    '',
    null,
    undefined,
  ])('returns false for unsupported page %s', (url) => {
    expect(isSupportedJobPage(url)).toBe(false);
  });
});

describe('syncTabAction', () => {
  it('enables the toolbar action on supported LinkedIn job pages', async () => {
    const fake = createFakeAction();
    const result = await syncTabAction(fake.api, 42, 'https://www.linkedin.com/jobs/view/4341596129/');

    expect(result).toBe(true);
    expect(fake.enabled).toEqual([42]);
    expect(fake.disabled).toEqual([]);
  });

  it('disables the toolbar action on unsupported pages and missing URLs', async () => {
    const fake = createFakeAction();

    expect(await syncTabAction(fake.api, 7, 'https://www.linkedin.com/jobs/')).toBe(false);
    expect(await syncTabAction(fake.api, 8, 'https://www.linkedin.com/feed/')).toBe(false);
    expect(await syncTabAction(fake.api, 9, 'https://example.com/')).toBe(false);
    expect(await syncTabAction(fake.api, 10, undefined)).toBe(false);

    expect(fake.enabled).toEqual([]);
    expect(fake.disabled).toEqual([7, 8, 9, 10]);
  });
});

describe('syncAllTabs', () => {
  it('disables the default action globally and syncs every open tab with a numeric ID', async () => {
    const fake = createFakeAction();
    const tabs: TabsQueryApi = {
      query: async () => [
        { id: 1, url: 'https://www.linkedin.com/jobs/view/4341596129/' },
        { id: 2, url: 'https://www.linkedin.com/jobs/search/?currentJobId=123' },
        { id: 3, url: 'https://www.linkedin.com/jobs/collections/recommended/' },
        { id: 4, url: 'https://www.linkedin.com/jobs/search-results/?keywords=devops' },
        { id: 5, url: 'https://www.linkedin.com/jobs/?currentJobId=999' },
        { id: 6, url: 'https://www.linkedin.com/jobs/' },
        { id: 7, url: 'https://www.linkedin.com/feed/' },
        { id: 8, url: 'https://www.linkedin.com/in/someone/' },
        { id: 9, url: 'https://www.linkedin.com/messaging/' },
        { id: 10, url: 'https://example.com/' },
        { id: 11, url: 'https://www.google.com/' },
        { id: 12, url: 'chrome://extensions/' },
        { id: 13, url: undefined },
        { url: 'https://www.linkedin.com/jobs/view/999/' },
      ],
    };

    await syncAllTabs(fake.api, tabs);

    expect(fake.disabled[0]).toBeUndefined();
    expect(fake.enabled).toEqual([1, 2, 3, 4, 5]);
    expect(fake.disabled.slice(1)).toEqual([6, 7, 8, 9, 10, 11, 12, 13]);
  });

  it('continues syncing remaining tabs if one tab closes before its action updates', async () => {
    const enabled: number[] = [];
    const disabled: Array<number | undefined> = [];
    const api: ActionVisibilityApi = {
      enable: async (tabId?: number) => {
        if (tabId === 1) throw new Error('No tab with id: 1');
        if (tabId !== undefined) enabled.push(tabId);
      },
      disable: async (tabId?: number) => {
        disabled.push(tabId);
      },
    };
    const tabs: TabsQueryApi = {
      query: async () => [
        { id: 1, url: 'https://www.linkedin.com/jobs/view/4341596129/' },
        { id: 2, url: 'https://www.linkedin.com/jobs/search/?currentJobId=123' },
        { id: 3, url: 'https://example.com/' },
      ],
    };

    await syncAllTabs(api, tabs);

    expect(enabled).toEqual([2]);
    expect(disabled).toEqual([undefined, 3]);
  });
});
