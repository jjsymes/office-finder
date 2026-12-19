/**
 * @jest-environment jsdom
 * @jest-environment-options {"url": "https://www.linkedin.com/"}
 */
import { inferListingFromSnapshot, type PageSnapshot } from '../../src/core/listing';
import { collectPageSnapshot } from '../../src/extract/snapshot';

function setLinkedInPage(pathAndQuery: string, title: string, bodyHtml: string, headHtml = '') {
  window.history.replaceState({}, '', pathAndQuery);
  document.title = title;
  document.head.innerHTML = headHtml;
  document.body.innerHTML = bodyHtml;
}

function collectOnExternalPage(url: string, title: string, bodyHtml: string, headHtml = ''): PageSnapshot {
  const doc = new DOMParser().parseFromString(
    `<!doctype html><html><head><title>${title}</title>${headHtml}</head><body>${bodyHtml}</body></html>`,
    'text/html',
  );
  const runIsolated = new Function('window', 'document', `return (${collectPageSnapshot.toString()})();`);
  return runIsolated({ location: new URL(url) }, doc) as PageSnapshot;
}

describe('collectPageSnapshot', () => {
  beforeEach(() => {
    setLinkedInPage('/', '', '');
  });

  it('is completely self-contained when serialized for chrome.scripting.executeScript', () => {
    setLinkedInPage(
      '/jobs/view/123456/',
      'Engineer | LinkedIn',
      `
      <div class="jobs-details">
        <div class="job-details-jobs-unified-top-card__company-name"><a href="/company/isolated/">Isolated Corp</a></div>
        <div class="job-details-jobs-unified-top-card__primary-description-container">Bristol, England, United Kingdom · 1 day ago</div>
      </div>
      `,
      '<meta property="og:site_name" content="LinkedIn">',
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(snapshot.url).toBe('https://www.linkedin.com/jobs/view/123456/');
    expect(snapshot.meta.siteName).toBe('LinkedIn');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Isolated Corp',
      location: 'Bristol, England, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:123456',
      source: 'linkedin-dom',
    });
  });

  it('reads only the selected job details pane on LinkedIn split-pane pages and ignores unselected cards', () => {
    setLinkedInPage(
      '/jobs/search/?currentJobId=999002',
      'Engineer jobs | LinkedIn',
      `
      <ul class="jobs-search-results-list">
        <li data-occludable-job-id="999001">
          <div class="artdeco-entity-lockup__subtitle">Unselected First Corp</div>
          <div class="artdeco-entity-lockup__caption">New York, NY</div>
        </li>
        <li class="jobs-search-results-list__list-item--active" data-occludable-job-id="999002">
          <div class="artdeco-entity-lockup__subtitle">Selected Second Corp</div>
          <div class="artdeco-entity-lockup__caption">London, UK</div>
        </li>
      </ul>
      <div class="scaffold-layout__detail">
        <div class="jobs-details">
          <div class="job-details-jobs-unified-top-card__company-name">
            <a href="/company/selected-second/">Selected Second Corp</a>
          </div>
          <div class="job-details-jobs-unified-top-card__primary-description-container">
            <span>London, England, United Kingdom</span> · <span>2 days ago</span> · <span>40 applicants</span>
          </div>
          <span class="job-details-jobs-unified-top-card__workplace-type">Hybrid</span>
          <section class="jobs-similar-jobs">
            <h2>Similar jobs</h2>
            <a href="/company/other-co/">Other Co</a>
          </section>
        </div>
      </div>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(snapshot.linkedin?.jobId).toBe('999002');
    expect(snapshot.linkedin?.companies).toContain('Selected Second Corp');
    expect(snapshot.linkedin?.companies).not.toContain('Unselected First Corp');
    expect(snapshot.linkedin?.companies).not.toContain('Other Co');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Selected Second Corp',
      location: 'London, England, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:999002',
      source: 'linkedin-dom',
    });
  });

  it('handles obfuscated LinkedIn DOM classes using company links, middot metadata, and workplace pills', () => {
    setLinkedInPage(
      '/jobs/view/777888/',
      'Senior Engineer | LinkedIn',
      `
      <main>
        <div class="a1b2">
          <a href="/company/monzo-bank/"><img alt="Monzo Bank logo" /></a>
          <div class="c3d4">
            <span>London, England, United Kingdom</span><span> · </span><span>Reposted 3 days ago</span>
          </div>
          <div class="e5f6">
            <button type="button">On-site</button>
          </div>
        </div>
        <section>
          <h2>Similar jobs</h2>
          <a href="/company/competitor/">Competitor Ltd</a>
          <div><span>Paris, France</span> · <span>1 day ago</span></div>
        </section>
      </main>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Monzo Bank',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:777888',
      source: 'linkedin-dom',
    });
  });

  it('finds the details pane on obfuscated LinkedIn split-pane pages with bullet separators and ignores unselected cards', () => {
    setLinkedInPage(
      '/jobs/search/?currentJobId=888002',
      'Engineer jobs | LinkedIn',
      `
      <main>
        <div class="obf-layout">
          <div class="obf-rail">
            <ul class="obf-list">
              <li class="obf-card">
                <a href="/jobs/view/888001/"><h1>Unselected Role</h1></a>
                <a href="/company/unselected-co/">Unselected Co</a>
                <div>New York, NY • 1 day ago</div>
              </li>
              <li class="obf-card">
                <a href="/jobs/view/888002/">Selected Role</a>
                <a href="/company/selected-obf/">Selected Obf Corp</a>
                <div>London, UK • 3 days ago</div>
              </li>
            </ul>
          </div>
          <div class="obf-detail">
            <div class="obf-header">
              <a href="/company/selected-obf/">Selected Obf Corp</a>
            </div>
            <h1>Staff Platform Engineer</h1>
            <div class="obf-meta">
              <span>Manchester, England, United Kingdom</span> • <span>3 days ago</span> • <span>25 applicants</span>
            </div>
            <div class="obf-pills">
              <button type="button">Hybrid</button>
            </div>
            <section>
              <h2>Similar jobs</h2>
              <a href="/company/similar-co/">Similar Co</a>
              <div>Paris, France • 2 days ago</div>
            </section>
          </div>
        </div>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(snapshot.linkedin?.companies).toContain('Selected Obf Corp');
    expect(snapshot.linkedin?.companies).not.toContain('Unselected Co');
    expect(snapshot.linkedin?.companies).not.toContain('Similar Co');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Selected Obf Corp',
      location: 'Manchester, England, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:888002',
      source: 'linkedin-dom',
    });
  });

  it('falls back to the active job card in the left rail when the details pane is empty', () => {
    setLinkedInPage(
      '/jobs/search/?currentJobId=444555',
      'Jobs | LinkedIn',
      `
      <ul class="jobs-search-results-list">
        <li data-occludable-job-id="444111">
          <div class="artdeco-entity-lockup__subtitle">Wrong Corp</div>
          <div class="artdeco-entity-lockup__caption">Paris, France</div>
        </li>
        <li class="jobs-search-results-list__list-item--active" data-occludable-job-id="444555">
          <div class="artdeco-entity-lockup__subtitle">Active Card Corp</div>
          <div class="artdeco-entity-lockup__caption">Cambridge, England, United Kingdom (Hybrid)</div>
        </li>
      </ul>
      <div class="jobs-details"></div>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Active Card Corp',
      location: 'Cambridge, England, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:444555',
      source: 'linkedin-dom',
    });
  });

  it('extracts company, location, and job ID from live guest LinkedIn /jobs/search/ details pane', () => {
    setLinkedInPage(
      '/jobs/search/?keywords=Software+Engineer&location=London',
      'Software Engineer jobs in London | LinkedIn',
      `
      <main>
        <section class="two-pane-serp-page__results-list">
          <ul class="jobs-search__results-list">
            <li>
              <div class="base-card">
                <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/other-role-1111111111">Other Role</a>
                <h4 class="base-search-card__subtitle">Other Corp</h4>
                <span class="job-search-card__location">Paris, France</span>
              </div>
            </li>
          </ul>
        </section>
        <section class="two-pane-serp-page__detail-view">
          <div class="details-pane__content">
            <section class="top-card-layout">
              <div class="top-card-layout__entity-info">
                <a class="topcard__link" href="https://www.linkedin.com/jobs/view/software-engineer-at-monzo-4341596129?position=1">
                  <h2 class="top-card-layout__title">Software Engineer</h2>
                </a>
                <h4 class="top-card-layout__second-subline">
                  <div class="topcard__flavor-row">
                    <span class="topcard__flavor">
                      <a class="topcard__org-name-link" href="https://uk.linkedin.com/company/monzo-bank">Monzo Bank</a>
                    </span>
                    <span class="topcard__flavor topcard__flavor--bullet">London, England, United Kingdom</span>
                  </div>
                  <div class="topcard__flavor-row">
                    <span class="posted-time-ago__text">2 weeks ago</span>
                    <span class="num-applicants__caption">Over 200 applicants</span>
                  </div>
                </h4>
              </div>
            </section>
          </div>
        </section>
      </main>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Monzo Bank',
      location: 'London, England, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:4341596129',
      source: 'linkedin-dom',
    });
  });

  it('extracts location from unified top-card .tvm__text spans when no literal middot separator is present', () => {
    setLinkedInPage(
      '/jobs/search/?currentJobId=555001',
      'Engineer jobs | LinkedIn',
      `
      <div class="jobs-details">
        <div class="job-details-jobs-unified-top-card__company-name">
          <a href="/company/deliveroo/">Deliveroo</a>
        </div>
        <div class="job-details-jobs-unified-top-card__primary-description-container">
          <div class="t-black--light">
            <span class="tvm__text tvm__text--low-emphasis">London, England, United Kingdom</span>
            <span class="tvm__text tvm__text--low-emphasis">2 weeks ago</span>
            <span class="tvm__text tvm__text--positive">Over 100 people clicked apply</span>
          </div>
        </div>
      </div>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Deliveroo',
      location: 'London, England, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:555001',
      source: 'linkedin-dom',
    });
  });

  it('finds sibling location metadata in obfuscated SDUI split-pane layouts without middots or legacy classes', () => {
    setLinkedInPage(
      '/jobs/search/?currentJobId=666002',
      'Engineer jobs | LinkedIn',
      `
      <main>
        <div class="x-split">
          <div class="x-left">
            <ul>
              <li>
                <a href="/jobs/view/666001/">Unselected Role</a>
                <a href="/company/unselected/">Unselected Inc</a>
                <span>Dublin, Ireland</span>
              </li>
              <li>
                <a href="/jobs/view/666002/">Selected Role</a>
                <a href="/company/skyscanner/">Skyscanner</a>
              </li>
            </ul>
          </div>
          <div class="x-right">
            <div class="x-top-header">
              <div class="x-company-row">
                <a href="/company/skyscanner/">Skyscanner</a>
              </div>
              <h1>Principal Software Engineer</h1>
            </div>
            <div class="x-meta-row">
              <span>Edinburgh, Scotland, United Kingdom</span>
              <span>3 days ago</span>
              <span>42 applicants</span>
            </div>
            <div class="x-workplace">
              <span>Hybrid</span>
            </div>
          </div>
        </div>
      </main>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Skyscanner',
      location: 'Edinburgh, Scotland, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:666002',
      source: 'linkedin-dom',
    });
  });

  it('falls back to the active card location when the details pane only has noise middot metadata', () => {
    setLinkedInPage(
      '/jobs/search/?currentJobId=777002',
      'Engineer jobs | LinkedIn',
      `
      <ul class="jobs-search-results-list">
        <li data-occludable-job-id="777001">
          <div class="artdeco-entity-lockup__subtitle">Other Bank</div>
          <div class="artdeco-entity-lockup__caption">Leeds, England, United Kingdom</div>
        </li>
        <li class="jobs-search-results-list__list-item--active" data-occludable-job-id="777002">
          <div class="artdeco-entity-lockup__subtitle">Barclays</div>
          <div class="artdeco-entity-lockup__caption">Manchester, England, United Kingdom</div>
        </li>
      </ul>
      <div class="jobs-details">
        <div class="job-details-jobs-unified-top-card__company-name">
          <a href="/company/barclays/">Barclays</a>
        </div>
        <div class="job-details-jobs-unified-top-card__job-insight">
          <span>Full-time · Mid-Senior level</span>
        </div>
        <div class="job-details-jobs-unified-top-card__job-insight">
          <span>10,001+ employees · Financial Services</span>
        </div>
      </div>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Barclays',
      location: 'Manchester, England, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:777002',
      source: 'linkedin-dom',
    });
  });

  it('extracts the 2026 LinkedIn SDUI card layout with <p> title, standalone location, and promoted metadata line', () => {
    setLinkedInPage(
      '/jobs/search-results/?currentJobId=4399001122',
      'Senior DevOps Engineer | LinkedIn',
      `
      <div role="main">
        <div class="sdui-split">
          <div class="sdui-rail">
            <ul>
              <li>
                <a href="/jobs/view/4399000001/">Other Role</a>
                <a href="/company/other-corp/">Other Corp</a>
                <p>Dublin, Ireland</p>
              </li>
              <li>
                <a href="/jobs/view/4399001122/">Senior DevOps Engineer</a>
                <a href="/company/cord/">cord</a>
              </li>
            </ul>
          </div>
          <div class="sdui-card">
            <div class="sdui-company">
              <a href="/company/cord/"><img alt="cord logo" /></a>
              <a href="/company/cord/">cord</a>
            </div>
            <div class="sdui-title">
              <p>Senior DevOps Engineer</p>
              <svg aria-label="Verified"></svg>
            </div>
            <div class="sdui-location">
              <p>London Area, United Kingdom</p>
            </div>
            <div class="sdui-promo">
              <p><span>Promoted by hirer</span><span> · </span><span>Responses managed off LinkedIn</span></p>
            </div>
            <div class="sdui-pills">
              <span>Hybrid</span>
              <span>Full-time</span>
            </div>
            <div class="sdui-actions">
              <a href="https://cord.co/apply">Apply</a>
              <button type="button">Save</button>
            </div>
          </div>
        </div>
      </div>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(snapshot.linkedin?.companies).toContain('cord');
    expect(snapshot.linkedin?.companies).not.toContain('Other Corp');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'cord',
      location: 'London Area, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:4399001122',
      source: 'linkedin-dom',
    });
  });

  it('extracts 2026 LinkedIn SDUI card when location sits directly above workplace pills with logo-only company markup', () => {
    setLinkedInPage(
      '/jobs/collections/recommended/?currentJobId=4399002233',
      'Senior DevOps Engineer | LinkedIn',
      `
      <main>
        <div class="sdui-split">
          <div class="sdui-rail">
            <ul>
              <li>
                <a href="/jobs/view/4399000002/">Unselected Role</a>
                <img alt="Other Co logo" />
                <p>Paris, France</p>
              </li>
            </ul>
          </div>
          <div class="sdui-card">
            <div class="sdui-company">
              <img alt="cord logo" />
              <span>cord</span>
            </div>
            <div class="sdui-title">
              <p>Senior DevOps Engineer</p>
            </div>
            <div class="sdui-location">
              <p>London Area, United Kingdom</p>
            </div>
            <div class="sdui-pills">
              <button type="button">Hybrid</button>
              <button type="button">Full-time</button>
            </div>
            <div class="sdui-actions">
              <button type="button">Easy Apply</button>
              <button type="button">Save</button>
            </div>
          </div>
        </div>
      </main>
      `,
    );

    const snapshot = collectPageSnapshot();
    expect(snapshot.linkedin?.companies).toContain('cord');
    expect(snapshot.linkedin?.companies).not.toContain('Other Co');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'cord',
      location: 'London Area, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:4399002233',
      source: 'linkedin-dom',
    });
  });

  it('ignores div-based search-results left rail and 99+ results header on 2026 LinkedIn split-pane pages', () => {
    setLinkedInPage(
      '/jobs/search-results/?currentJobId=4492414100',
      'DevOps Engineer | LinkedIn',
      `
      <main>
        <div class="split-pane">
          <div class="left-rail">
            <h2>Jobs that match your profile</h2>
            <p>Based on your profile and the job criteria</p>
            <div>99+ results · How promoted jobs are ranked</div>
            <div class="job-card">
              <a href="/jobs/view/4492414100/">DevOps Engineer</a>
              <p>Nearform</p>
              <p>London Area, United Kingdom (Remote)</p>
            </div>
            <div class="job-card">
              <a href="/jobs/view/4492414999/">Senior DevOps Engineer</a>
              <p>Drive</p>
              <p>London Area, United Kingdom</p>
            </div>
          </div>
          <div class="right-pane">
            <div class="company-row">
              <a href="/company/nearform/"><img alt="Nearform" /></a>
              <a href="/company/nearform/">Nearform</a>
            </div>
            <h2>DevOps Engineer</h2>
            <p>London Area, United Kingdom</p>
            <p>Promoted by hirer · Responses managed off LinkedIn</p>
            <div>
              <span>Remote</span>
              <span>Full-time</span>
            </div>
            <div>
              <a href="https://nearform.example/apply">Apply</a>
              <button type="button">Save</button>
            </div>
          </div>
        </div>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(snapshot.linkedin?.locations).not.toContain('99+ results');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Nearform',
      location: 'London Area, United Kingdom (Remote)',
      workplaceType: 'Remote',
      sourceKey: 'linkedin:4492414100',
      source: 'linkedin-dom',
    });
  });

  it('extracts 2026 LinkedIn /jobs/view/ pages without <main> or " logo" alt suffix', () => {
    const renderViewPage = (companyMarkup: string) => `
      <header>
        <nav>
          <a href="/feed/"><img alt="LinkedIn" /></a>
          <a href="/company/linkedin/">LinkedIn</a>
          <span>Jobs</span>
        </nav>
      </header>
      <div class="page-wrapper">
        <div class="job-header-card">
          <div class="company-header">${companyMarkup}</div>
          <p>Senior Devops Engineer</p>
          <p>London, England, United Kingdom</p>
          <p>Promoted by hirer · Responses managed off LinkedIn</p>
          <div>
            <span>Hybrid</span>
            <span>Full-time</span>
          </div>
          <div>
            <a href="https://lseg.example/apply">Apply</a>
            <button type="button">Save</button>
          </div>
        </div>
        <div class="match-card">
          <h2>Your profile and resume match the required qualifications well</h2>
          <p>Determine your fit for this role</p>
        </div>
      </div>
    `;

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);

    setLinkedInPage(
      '/jobs/view/4492419999/',
      'Senior Devops Engineer | LinkedIn',
      renderViewPage(
        '<img alt="LSEG" src="https://media.licdn.com/dms/image/company-logo_100_100/lseg" /><span>LSEG</span>',
      ),
    );
    const plainCompanySnapshot = runIsolated() as PageSnapshot;
    expect(inferListingFromSnapshot(plainCompanySnapshot)).toEqual({
      company: 'LSEG',
      location: 'London, England, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:4492419999',
      source: 'linkedin-dom',
    });

    setLinkedInPage(
      '/jobs/view/4492419999/',
      'Senior Devops Engineer | LinkedIn',
      renderViewPage(
        '<a href="/company/lseg/"><img alt="LSEG" src="https://media.licdn.com/dms/image/company-logo_100_100/lseg" /></a><a href="/company/lseg/">LSEG</a>',
      ),
    );
    const linkedCompanySnapshot = runIsolated() as PageSnapshot;
    expect(inferListingFromSnapshot(linkedCompanySnapshot)).toEqual({
      company: 'LSEG',
      location: 'London, England, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:4492419999',
      source: 'linkedin-dom',
    });
  });

  it('extracts a 2026 LinkedIn /jobs/view/ card inside an interop-iframe using the forwarded topUrl', () => {
    const iframeDoc = new DOMParser().parseFromString(
      `<!doctype html><html><head><title></title></head><body>
        <div class="job-header-card">
          <div class="company-header">
            <a href="/company/openai/"><img alt="OpenAI logo" /></a>
            <a href="/company/openai/">OpenAI</a>
          </div>
          <p>Software Engineer, Cloud Infrastructure</p>
          <p>London, England, United Kingdom</p>
          <p>Promoted by hirer · Responses managed off LinkedIn</p>
          <div>
            <span>On-site</span>
            <span>Full-time</span>
          </div>
          <div>
            <a href="https://openai.com/careers/apply">Apply</a>
            <button type="button">Save</button>
          </div>
        </div>
      </body></html>`,
      'text/html',
    );
    const runIsolated = new Function(
      'window',
      'document',
      'topUrl',
      `return (${collectPageSnapshot.toString()})(topUrl);`,
    );
    const snapshot = runIsolated(
      { location: new URL('https://www.linkedin.com/preload/') },
      iframeDoc,
      'https://www.linkedin.com/jobs/view/4417164240/',
    ) as PageSnapshot;

    expect(snapshot.url).toBe('https://www.linkedin.com/jobs/view/4417164240/');
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'OpenAI',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4417164240',
      source: 'linkedin-dom',
    });
  });

  it('pierces an open shadowRoot inside an empty Ember navbar shell on LinkedIn /jobs/view/', () => {
    setLinkedInPage(
      '/jobs/view/4417164240/',
      'Software Engineer, Cloud Infrastructure | LinkedIn',
      `
      <header>
        <nav>
          <a href="/feed/"><img alt="LinkedIn" /></a>
          <a href="/company/linkedin/">LinkedIn</a>
          <span>Jobs</span>
        </nav>
      </header>
      <div id="sdui-host"></div>
      `,
    );

    const host = document.getElementById('sdui-host');
    if (!host) throw new Error('Expected shadow host');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <div class="company-header">
        <a href="/company/openai/"><img alt="OpenAI logo" /></a>
        <a href="/company/openai/">OpenAI</a>
      </div>
      <p>Software Engineer, Cloud Infrastructure</p>
      <p>London, England, United Kingdom</p>
      <p>Promoted by hirer · Responses managed off LinkedIn</p>
      <div>
        <span>On-site</span>
        <span>Full-time</span>
      </div>
      <div>
        <a href="https://openai.com/careers/apply">Apply</a>
        <button type="button">Save</button>
      </div>
    `;

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'OpenAI',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4417164240',
      source: 'linkedin-dom',
    });
  });

  it('extracts live signed-in /jobs/view/ wrapped in a single outer <section> containing About the job, alumni, salary, and More jobs', () => {
    setLinkedInPage(
      '/jobs/view/4488969122/',
      'Senior Software Engineer (Remote, United Kingdom) | Ticketmaster | LinkedIn',
      `
      <main id="workspace">
        <section class="etwhkb etwhue">
          <div class="job-header-card">
            <a href="https://www.linkedin.com/company/ticketmaster/life/">
              <img alt="Ticketmaster" />
              <span>Ticketmaster</span>
            </a>
            <p>Senior Software Engineer (Remote, United Kingdom)</p>
            <p><span>United Kingdom</span></p>
            <div><p><span><span>Promoted by hirer · </span><span>Responses managed off LinkedIn</span></span></p></div>
            <div>
              <span>Remote</span>
              <span>Full-time</span>
            </div>
            <div>
              <button type="button" aria-label="Apply on company website">Apply</button>
              <button type="button" aria-label="Save the job">Save</button>
            </div>
          </div>
          <div class="people-card">
            <h3>People you can reach out to</h3>
            <p><span>12 company alumni work here</span> · <span>See connections</span></p>
          </div>
          <div class="about-job-block">
            <h2>About the job</h2>
            <p>Build ticketing systems at scale.</p>
          </div>
          <div class="more-jobs-block">
            <h2>More jobs</h2>
            <a href="https://www.linkedin.com/company/other-co/">Other Co</a>
            <p><span>60K GBP/yr - 80K GBP/yr</span> · <span>110K GBP/yr</span></p>
          </div>
        </section>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(snapshot.linkedin?.companies).toEqual(['Ticketmaster']);
    expect(snapshot.linkedin?.locations).not.toEqual(
      expect.arrayContaining([expect.stringMatching(/alumni work here|GBP\/yr/i)]),
    );
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Ticketmaster',
      location: 'United Kingdom (Remote)',
      workplaceType: 'Remote',
      sourceKey: 'linkedin:4488969122',
      source: 'linkedin-dom',
    });
  });

  it('collects JSON-LD scripts and meta tags on non-LinkedIn pages while capping oversized scripts', () => {
    const oversized = JSON.stringify({ data: 'x'.repeat(210_000) });
    const valid = JSON.stringify({
      '@type': 'JobPosting',
      hiringOrganization: { name: 'Greenhouse Co' },
      jobLocation: { address: { addressLocality: 'Berlin', addressCountry: 'DE' } },
    });
    const snapshot = collectOnExternalPage(
      'https://boards.greenhouse.io/greenhouseco/jobs/42',
      'Engineer at Greenhouse Co',
      `<script type="application/ld+json">${oversized}</script><script type="application/ld+json">${valid}</script>`,
      '<meta property="og:title" content="Engineer"><meta name="description" content="Role description">',
    );

    expect(snapshot.linkedin).toBeNull();
    expect(snapshot.jsonLd).toHaveLength(1);
    expect(snapshot.meta).toEqual({ siteName: null, ogTitle: 'Engineer', description: 'Role description' });
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Greenhouse Co',
      location: 'Berlin, Germany',
      workplaceType: null,
      sourceKey: 'https://boards.greenhouse.io/greenhouseco/jobs/42#greenhouse co|berlin, germany',
      source: 'json-ld',
    });
  });

  it('extracts a 2,500+ node searched-term LinkedIn /jobs/search-results/ page rapidly without freezing', () => {
    const filterButtons = Array.from({ length: 18 }, (_, i) => `<button type="button">Filter ${i}</button>`).join('');
    const leftCards = Array.from({ length: 25 }, (_, i) => {
      const id = i === 0 ? '4489805344' : String(4489805345 + i);
      const role = i === 0 ? 'Software Development Engineer II' : `Software Development Engineer ${i}`;
      return `
        <div class="card-outer" data-display-contents="true">
          <div role="button" tabindex="0" componentkey="job-card-component-ref-${id}">
            <div componentkey="job-card-component-ref-${id}">
              <figure aria-hidden="true"><img alt="" src="https://media.licdn.com/company-logo_100_100/expedia" /></figure>
              <div>
                <p><span aria-hidden="true">${role}</span></p>
                <div><p>Expedia Group</p></div>
                <p>London (On-site)</p>
                <p><span>17 school alumni work here</span></p>
                <p>Viewed</p>
                <button type="button" aria-label="Dismiss ${role} job">X</button>
              </div>
              <div><span>extra</span><span>nested</span><span>nodes</span><span>for</span><span>scale</span></div>
            </div>
          </div>
        </div>
      `;
    }).join('');
    const fillerDetails = Array.from(
      { length: 120 },
      (_, i) => `<div><p><span>Requirement item ${i} with extra DOM nodes</span></p></div>`,
    ).join('');

    setLinkedInPage(
      '/jobs/search-results/?currentJobId=4489805344&keywords=EXPEDIA',
      'EXPEDIA | LinkedIn',
      `
      <div id="root">
        <header><nav><a href="/feed/">LinkedIn</a><div>${filterButtons}</div></nav></header>
        <main id="workspace">
          <div class="outer-wrap">
            <div class="search-shell">
              <header class="results-banner">
                <p>99+ results</p>
                <button type="button">London Area, United Kingdom</button>
              </header>
              <div class="split-view">
                <div class="left-rail">${leftCards}</div>
                <div class="right-pane">
                  <div data-testid="lazy-column">
                    <div class="header-card">
                      <div>
                        <a href="https://www.linkedin.com/company/expediagroup/life/" aria-label="Company, Expedia Group.">
                          <figure><img alt="Company logo for, Expedia Group." src="https://media.licdn.com/company-logo_100_100/expedia" /></figure>
                          <p><span role="link">Expedia Group</span></p>
                        </a>
                        <p><a href="https://www.linkedin.com/jobs/view/4489805344/?alternateChannel=search">Software Development Engineer II</a></p>
                        <p><span>London, England, United Kingdom</span></p>
                        <div><p><span><span>Promoted by hirer · </span><span>Responses managed off LinkedIn</span></span></p></div>
                      </div>
                      <div>
                        <a href="https://www.linkedin.com/jobs/search-results/?currentJobId=4489805344&keywords=EXPEDIA"><span>On-site</span></a>
                        <a href="https://www.linkedin.com/jobs/search-results/?currentJobId=4489805344&keywords=EXPEDIA"><span>Full-time</span></a>
                      </div>
                      <div>
                        <button type="button" aria-label="Apply on company website"><span>Apply</span></button>
                        <button type="button" aria-label="Save the job"><span>Save</span></button>
                      </div>
                    </div>
                    <div id="job-details">${fillerDetails}</div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </main>
      </div>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const started = performance.now();
    const snapshot = runIsolated() as PageSnapshot;
    const elapsedMs = performance.now() - started;

    expect(elapsedMs).toBeLessThan(200);
    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Expedia Group',
      location: 'London, England, United Kingdom',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4489805344',
      source: 'linkedin-dom',
    });
  });

  it('falls back cleanly to the active SDUI left-rail card when the right details pane has not rendered yet', () => {
    setLinkedInPage(
      '/jobs/search-results/?currentJobId=4489805344&keywords=EXPEDIA',
      'EXPEDIA | LinkedIn',
      `
      <main id="workspace">
        <div class="left-rail">
          <div role="button" tabindex="0" componentkey="job-card-component-ref-4489805344">
            <p><span aria-hidden="true">Software Development Engineer II</span></p>
            <div><p>Expedia Group</p></div>
            <p>London (On-site)</p>
            <p><span>17 school alumni work here</span></p>
            <p>Viewed</p>
          </div>
          <div role="button" tabindex="0" componentkey="job-card-component-ref-9999999999">
            <p><span>Other Role</span></p>
            <div><p>Other Co</p></div>
            <p>Dublin (Remote)</p>
          </div>
        </div>
        <div class="right-pane"><p>Loading job details…</p></div>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Expedia Group',
      location: 'London',
      workplaceType: 'On-site',
      sourceKey: 'linkedin:4489805344',
      source: 'linkedin-dom',
    });
  });

  it('extracts company from aria-label/logo-alt prefix and location from a bare header leaf without metadata cues', () => {
    setLinkedInPage(
      '/jobs/view/4489805344/',
      'Software Development Engineer II | LinkedIn',
      `
      <main id="workspace">
        <div class="header-card">
          <a href="https://www.linkedin.com/company/expediagroup/life/" aria-label="Company, Expedia Group.">
            <img alt="Company logo for, Expedia Group." src="https://media.licdn.com/company-logo_100_100/expedia" />
          </a>
          <h1>Software Development Engineer II</h1>
          <p><span>London, England, United Kingdom</span></p>
          <div>
            <button type="button" aria-label="Apply on company website">Apply</button>
            <button type="button" aria-label="Save the job">Save</button>
          </div>
        </div>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Expedia Group',
      location: 'London, England, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:4489805344',
      source: 'linkedin-dom',
    });
  });

  it('extracts already-saved/closed job pages (Saved button only, no Apply button) and company-tab currentJobId views', () => {
    setLinkedInPage(
      '/company/expediagroup/jobs/?currentJobId=4489805344',
      'Expedia Group Jobs | LinkedIn',
      `
      <main>
        <div class="job-drawer">
          <a href="https://www.linkedin.com/company/expediagroup/">Expedia Group</a>
          <p>Staff Infrastructure Engineer</p>
          <p><span>London, England, United Kingdom</span></p>
          <p>No longer accepting applications</p>
          <div>
            <span>Hybrid</span>
            <button type="button" aria-label="Unsave job">Saved</button>
          </div>
        </div>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Expedia Group',
      location: 'London, England, United Kingdom',
      workplaceType: 'Hybrid',
      sourceKey: 'linkedin:4489805344',
      source: 'linkedin-dom',
    });
  });

  it('extracts public SEO LinkedIn job-browser URLs like /jobs/expedia-jobs-london', () => {
    setLinkedInPage(
      '/jobs/expedia-jobs-london',
      '100+ Expedia jobs in London | LinkedIn',
      `
      <main>
        <ul class="jobs-search__results-list">
          <li><a href="/jobs/view/4489805344/">Software Development Engineer II</a></li>
        </ul>
        <section class="two-pane-serp-page__detail-view">
          <div class="top-card-layout">
            <a class="topcard__link" href="https://www.linkedin.com/jobs/view/4489805344/"><h2>Software Development Engineer II</h2></a>
            <a class="topcard__org-name-link" href="https://www.linkedin.com/company/expediagroup">Expedia Group</a>
            <span class="topcard__flavor topcard__flavor--bullet">London, England, United Kingdom</span>
          </div>
        </section>
      </main>
      `,
    );

    const runIsolated = new Function(`return (${collectPageSnapshot.toString()})();`);
    const snapshot = runIsolated() as PageSnapshot;

    expect(inferListingFromSnapshot(snapshot)).toEqual({
      company: 'Expedia Group',
      location: 'London, England, United Kingdom',
      workplaceType: null,
      sourceKey: 'linkedin:4489805344',
      source: 'linkedin-dom',
    });
  });
});
