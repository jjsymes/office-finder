import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';

const ROOT_DIR = resolve(process.cwd());
const DIST_DIR = join(ROOT_DIR, 'dist');
const TIMEOUT_MS = 15_000;

function findChromeBinary() {
  if (process.env.CHROME_BIN) {
    if (!existsSync(process.env.CHROME_BIN)) {
      throw new Error(`CHROME_BIN does not exist: ${process.env.CHROME_BIN}`);
    }
    return process.env.CHROME_BIN;
  }

  if (process.platform === 'darwin') {
    const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    if (existsSync(macChrome)) return macChrome;
    throw new Error(
      `Google Chrome not found at "${macChrome}". Install Google Chrome or set CHROME_BIN=/path/to/chrome.`,
    );
  }

  for (const candidate of ['google-chrome', 'chromium', 'chromium-browser']) {
    const found = spawnSync('which', [candidate], { encoding: 'utf8' });
    if (found.status === 0 && found.stdout.trim()) {
      return found.stdout.trim();
    }
  }

  throw new Error(
    'Google Chrome or Chromium not found on PATH. Install Google Chrome/Chromium or set CHROME_BIN=/path/to/chrome.',
  );
}

function expectedExtensionId(manifestKeyBase64) {
  const digest = createHash('sha256').update(Buffer.from(manifestKeyBase64, 'base64')).digest('hex');
  return [...digest.slice(0, 32)]
    .map((nibble) => String.fromCharCode('a'.charCodeAt(0) + parseInt(nibble, 16)))
    .join('');
}

async function waitFor(predicate, label, timeoutMs = TIMEOUT_MS) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 100));
  }
  const detail = lastError instanceof Error ? ` (last error: ${lastError.message})` : '';
  throw new Error(`Timed out waiting for ${label}${detail}`);
}

class CdpClient {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (typeof msg.id === 'number') {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method} failed: ${msg.error.message}`));
        } else {
          entry.resolve(msg.result ?? {});
        }
        return;
      }

      if (msg.method) {
        const key = `${msg.sessionId ?? ''}:${msg.method}`;
        for (const handler of this.listeners.get(key) ?? []) {
          handler(msg.params ?? {});
        }
        const wildcardKey = `*:${msg.method}`;
        for (const handler of this.listeners.get(wildcardKey) ?? []) {
          handler(msg.params ?? {}, msg.sessionId ?? null);
        }
      }
    });

    ws.addEventListener('close', () => {
      for (const [, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(`CDP connection closed while awaiting ${entry.method}`));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error(`Timed out connecting to ${wsUrl}`)), TIMEOUT_MS);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolveOpen();
      });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        rejectOpen(new Error(`WebSocket error connecting to ${wsUrl}`));
      });
    });
    return new CdpClient(ws);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolveCmd, rejectCmd) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectCmd(new Error(`CDP ${method} timed out after ${TIMEOUT_MS}ms`));
      }, TIMEOUT_MS);
      this.pending.set(id, { method, resolve: resolveCmd, reject: rejectCmd, timer });
      this.ws.send(JSON.stringify(payload));
    });
  }

  on(method, handler, sessionId = '*') {
    const key = `${sessionId}:${method}`;
    if (!this.listeners.has(key)) this.listeners.set(key, []);
    this.listeners.get(key).push(handler);
  }

  async eval(sessionId, expression) {
    const response = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
      sessionId,
    );
    if (response.exceptionDetails) {
      const text =
        response.exceptionDetails.exception?.description ??
        response.exceptionDetails.text ??
        'Evaluation threw an exception';
      throw new Error(text);
    }
    return response.result?.value;
  }

  close() {
    this.ws.close();
  }
}

const JOB_PAGE_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Local Job Shell</title></head>
<body>
  <h1>Role Shell</h1>
  <iframe sandbox="" srcdoc="<p>Sandboxed opaque frame</p>"></iframe>
  <iframe src="/job-frame"></iframe>
</body>
</html>`;

const JOB_FRAME_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Senior Engineer at Subframe Dynamics</title>
  <script type="application/ld+json">
  {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    "title": "Senior Platform Engineer",
    "hiringOrganization": { "@type": "Organization", "name": "Subframe Dynamics" },
    "jobLocation": {
      "@type": "Place",
      "address": { "@type": "PostalAddress", "addressLocality": "London", "addressCountry": "GB" }
    }
  }
  </script>
</head>
<body><p>Subframe Dynamics London role</p></body>
</html>`;

const LINKEDIN_VIEW_FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Senior Software Engineer (Remote, United Kingdom) | Ticketmaster | LinkedIn</title>
</head>
<body>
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
</body>
</html>`;

const LINKEDIN_SEARCH_RESULTS_FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Senior DevOps Engineer | LinkedIn</title>
</head>
<body>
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
</body>
</html>`;

const LINKEDIN_SEARCHED_TERM_FIXTURE_HTML = (() => {
  const filters = Array.from({ length: 16 }, (_, i) => `<button type="button">Filter ${i}</button>`).join('');
  const cards = Array.from({ length: 25 }, (_, i) => {
    const id = i === 0 ? '4489805344' : String(4489805345 + i);
    return `<div role="button" tabindex="0" componentkey="job-card-component-ref-${id}">
      <p><span>Software Development Engineer ${i === 0 ? 'II' : i}</span></p>
      <div><p>Expedia Group</p></div>
      <p>London (On-site)</p>
      <p><span>17 school alumni work here</span></p>
      <p>Viewed</p>
      <button type="button" aria-label="Dismiss Software Development Engineer job">X</button>
      <div><span>a</span><span>b</span><span>c</span><span>d</span><span>e</span></div>
    </div>`;
  }).join('');
  const bodyNodes = Array.from({ length: 180 }, (_, i) => `<div><p><span>Job detail line ${i}</span></p></div>`).join('');
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>EXPEDIA | LinkedIn</title></head>
<body>
  <header><nav>${filters}</nav></header>
  <main id="workspace">
    <div>
      <header><p>99+ results</p><button type="button">London Area, United Kingdom</button></header>
      <div class="split-view">
        <div class="left-rail">${cards}</div>
        <div class="right-pane">
          <div class="header-card">
            <a href="https://www.linkedin.com/company/expediagroup/life/" aria-label="Company, Expedia Group.">
              <img alt="Company logo for, Expedia Group." src="https://media.licdn.com/company-logo_100_100/expedia" />
              <p><span>Expedia Group</span></p>
            </a>
            <p><a href="https://www.linkedin.com/jobs/view/4489805344/?alternateChannel=search">Software Development Engineer II</a></p>
            <p><span>London, England, United Kingdom</span></p>
            <div><p><span><span>Promoted by hirer · </span><span>Responses managed off LinkedIn</span></span></p></div>
            <div><a href="#"><span>On-site</span></a><a href="#"><span>Full-time</span></a></div>
            <div><button type="button" aria-label="Apply on company website">Apply</button><button type="button" aria-label="Save the job">Save</button></div>
          </div>
          <div id="job-details">${bodyNodes}</div>
        </div>
      </div>
    </div>
  </main>
</body>
</html>`;
})();

const MIME_TYPES = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
};

function startLocalServer() {
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    if (pathname === '/job-page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(JOB_PAGE_HTML);
      return;
    }
    if (pathname === '/job-frame') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(JOB_FRAME_HTML);
      return;
    }
    if (pathname === '/fixture/view') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(LINKEDIN_VIEW_FIXTURE_HTML);
      return;
    }
    if (pathname === '/fixture/search-results') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(LINKEDIN_SEARCH_RESULTS_FIXTURE_HTML);
      return;
    }
    if (pathname === '/fixture/searched-term') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(LINKEDIN_SEARCHED_TERM_FIXTURE_HTML);
      return;
    }
    if (pathname.startsWith('/dist/')) {
      const relative = pathname.slice('/dist/'.length);
      const targetPath = resolve(DIST_DIR, relative);
      if (targetPath.startsWith(DIST_DIR + '/') && existsSync(targetPath)) {
        const mime = MIME_TYPES[extname(targetPath)] ?? 'application/octet-stream';
        res.writeHead(200, { 'content-type': mime });
        res.end(readFileSync(targetPath));
        return;
      }
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  });

  return new Promise((resolveServer, rejectServer) => {
    server.on('error', rejectServer);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      assert(address && typeof address === 'object', 'Expected HTTP server address');
      resolveServer({ server, origin: `http://127.0.0.1:${address.port}` });
    });
  });
}

async function launchChrome(chromeBin, userDataDir) {
  const args = [
    '--headless=new',
    `--user-data-dir=${userDataDir}`,
    '--remote-debugging-port=0',
    '--enable-unsafe-extension-debugging',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--metrics-recording-only',
    'about:blank',
  ];

  const child = spawn(chromeBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  let wsUrl = null;

  const ready = new Promise((resolveWs, rejectWs) => {
    const timer = setTimeout(
      () => rejectWs(new Error(`Timed out waiting for Chrome DevTools endpoint.\n${stderr}`)),
      TIMEOUT_MS,
    );

    const onChunk = (chunk) => {
      stderr += chunk.toString('utf8');
      const match = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr);
      if (match) {
        wsUrl = match[1];
        clearTimeout(timer);
        resolveWs(wsUrl);
      }
    };

    child.stderr.on('data', onChunk);
    child.on('exit', (code, signal) => {
      if (!wsUrl) {
        clearTimeout(timer);
        rejectWs(new Error(`Chrome exited early (code=${code}, signal=${signal}).\n${stderr}`));
      }
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      rejectWs(error);
    });
  });

  const browserWsUrl = await ready;
  return { child, browserWsUrl };
}

function attachErrorCollector(cdp, sessionId, bucket) {
  cdp.on(
    'Runtime.exceptionThrown',
    (params) => {
      const desc = params.exceptionDetails?.exception?.description ?? params.exceptionDetails?.text ?? 'Uncaught error';
      bucket.push(`exception: ${desc}`);
    },
    sessionId,
  );
  cdp.on(
    'Runtime.consoleAPICalled',
    (params) => {
      if (params.type === 'error') {
        const text = (params.args ?? []).map((arg) => arg.value ?? arg.description ?? '').join(' ');
        bucket.push(`console.error: ${text}`);
      }
    },
    sessionId,
  );
  cdp.on(
    'Log.entryAdded',
    (params) => {
      const entry = params.entry;
      if (!entry) return;
      if (entry.level === 'error' || entry.source === 'security') {
        bucket.push(`log(${entry.source}/${entry.level}): ${entry.text}`);
      }
    },
    sessionId,
  );
}

async function attachTarget(cdp, targetId, errorBucket) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  attachErrorCollector(cdp, sessionId, errorBucket);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Log.enable', {}, sessionId);
  return sessionId;
}

async function main() {
  if (!existsSync(join(DIST_DIR, 'manifest.json'))) {
    throw new Error('dist/manifest.json is missing. Run "make build" first.');
  }

  const manifest = JSON.parse(readFileSync(join(DIST_DIR, 'manifest.json'), 'utf8'));
  const expectedId = expectedExtensionId(manifest.key);
  const chromeBin = findChromeBinary();
  const userDataDir = mkdtempSync(join(tmpdir(), 'office-finder-chrome-'));
  const { server, origin } = await startLocalServer();

  let child = null;
  let cdp = null;

  try {
    const launched = await launchChrome(chromeBin, userDataDir);
    child = launched.child;
    cdp = await CdpClient.connect(launched.browserWsUrl);

    await cdp.send('Target.setDiscoverTargets', { discover: true });

    // 1. Load dist/ unpacked via Extensions.loadUnpacked and verify exact pinned ID.
    const { id: loadedId } = await cdp.send('Extensions.loadUnpacked', { path: DIST_DIR });
    assert.equal(
      loadedId,
      expectedId,
      `Loaded extension ID (${loadedId}) must match pinned manifest key ID (${expectedId})`,
    );
    console.log(`1. Loaded unpacked dist/ with pinned extension ID ${loadedId}`);

    // 2. Verify MV3 module service worker starts cleanly and action is disabled on non-LinkedIn tab.
    const swErrors = [];
    let swSession = null;
    let attachedSwTargetId = null;

    await waitFor(async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      const swTarget = targetInfos.find(
        (target) =>
          target.type === 'service_worker' && target.url === `chrome-extension://${loadedId}/background/worker.js`,
      );
      if (!swTarget) return false;
      if (attachedSwTargetId !== swTarget.targetId) {
        swSession = await attachTarget(cdp, swTarget.targetId, swErrors);
        attachedSwTargetId = swTarget.targetId;
      }
      const ready = await cdp.eval(
        swSession,
        `typeof chrome === 'object' && typeof chrome.tabs?.query === 'function' && typeof chrome.action?.isEnabled === 'function'`,
      );
      return ready === true;
    }, 'MV3 service worker with chrome extension bindings');

    const initialTabIds = await cdp.eval(
      swSession,
      `chrome.tabs.query({}).then((tabs) => tabs.map((tab) => tab.id).filter((id) => typeof id === 'number'))`,
    );

    const jobPageUrl = `${origin}/job-page`;
    const { targetId: tabTargetId } = await cdp.send('Target.createTarget', { url: jobPageUrl });
    const tabErrors = [];
    const tabSession = await attachTarget(cdp, tabTargetId, tabErrors);
    await cdp.send('Page.enable', {}, tabSession);

    await waitFor(
      async () =>
        cdp.eval(
          tabSession,
          `document.readyState === 'complete' &&
           document.querySelectorAll('iframe').length === 2 &&
           Boolean(document.querySelector('iframe[src="/job-frame"]')?.contentDocument?.querySelector('script[type="application/ld+json"]'))`,
        ),
      'local job page with sandboxed and same-origin iframes',
    );

    const localTabId = await waitFor(
      async () =>
        cdp.eval(
          swSession,
          `(async () => {
            const before = new Set(${JSON.stringify(initialTabIds)});
            const tabs = await chrome.tabs.query({});
            const created = tabs.find((tab) => typeof tab.id === 'number' && !before.has(tab.id));
            return created?.id ?? null;
          })()`,
        ),
      'local test tab id in service worker',
    );

    await waitFor(
      async () => {
        const enabled = await cdp.eval(swSession, `chrome.action.isEnabled(${localTabId})`);
        return enabled === false;
      },
      'action disabled on non-LinkedIn tab',
    );
    assert.deepEqual(swErrors, [], `Unexpected service worker errors: ${swErrors.join('; ')}`);
    console.log(`2. Verified service worker active and chrome.action.isEnabled(${localTabId}) === false on non-LinkedIn tab`);

    // 3. Enable action for local test tab, trigger real popup via Extensions.triggerAction, verify activeTab + allFrames prefill.
    await cdp.eval(
      swSession,
      `(async () => {
        await chrome.tabs.update(${localTabId}, { active: true });
        await chrome.action.enable(${localTabId});
      })()`,
    );

    const tabWrapperTarget = await waitFor(async () => {
      const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
      return targetInfos.find((target) => target.type === 'tab' && target.url === jobPageUrl);
    }, 'tab target for Extensions.triggerAction');

    await cdp.send('Extensions.triggerAction', { id: loadedId, targetId: tabWrapperTarget.targetId });

    const popupTarget = await waitFor(async () => {
      const { targetInfos } = await cdp.send('Target.getTargets');
      return targetInfos.find(
        (target) => target.url === `chrome-extension://${loadedId}/popup/popup.html`,
      );
    }, 'live extension popup target');

    const popupErrors = [];
    const popupSession = await attachTarget(cdp, popupTarget.targetId, popupErrors);

    const prefilled = await waitFor(
      async () =>
        cdp.eval(
          popupSession,
          `(() => {
            const company = document.querySelector('#company')?.value ?? '';
            const location = document.querySelector('#location')?.value ?? '';
            return company && location ? { company, location } : null;
          })()`,
        ),
      'popup activeTab + allFrames prefill',
    );

    assert.equal(prefilled.company, 'Subframe Dynamics');
    assert.equal(prefilled.location, 'London, United Kingdom');
    assert.deepEqual(popupErrors, [], `Unexpected popup console/CSP errors: ${popupErrors.join('; ')}`);

    const untrustedStorageCheck = await cdp.eval(
      swSession,
      `(async () => {
        const [{ result }] = await chrome.scripting.executeScript({
          target: { tabId: ${localTabId} },
          func: async () => {
            try {
              await chrome.storage.local.get(null);
              return { blocked: false, message: '' };
            } catch (error) {
              return { blocked: true, message: error instanceof Error ? error.message : String(error) };
            }
          },
        });
        return result;
      })()`,
    );
    assert.equal(
      untrustedStorageCheck?.blocked,
      true,
      `Expected chrome.storage.local to block untrusted content scripts, got: ${JSON.stringify(untrustedStorageCheck)}`,
    );
    assert.match(untrustedStorageCheck.message, /Access to storage is not allowed from this context/i);
    assert.deepEqual(swErrors, [], `Unexpected service worker errors after storage access check: ${swErrors.join('; ')}`);
    console.log(
      `3. Verified live popup pre-filled company="${prefilled.company}", location="${prefilled.location}" via activeTab + allFrames, and chrome.storage.local blocks untrusted content scripts`,
    );

    // 4. Click AI research -> Research with AI and verify real chrome.runtime.sendMessage round-trip.
    await cdp.eval(
      popupSession,
      `(() => {
        document.querySelector('#ai').click();
        document.querySelector('#submit').click();
      })()`,
    );

    const aiNotice = await waitFor(
      async () =>
        cdp.eval(
          popupSession,
          `(() => {
            const output = document.querySelector('#output');
            const button = output?.querySelector('button');
            if (!output || !button) return null;
            return { text: output.textContent ?? '', buttonText: button.textContent ?? '' };
          })()`,
        ),
      'missing-key Open Settings notice after AI research click',
    );

    assert.match(aiNotice.text, /Add your OpenAI API key in Settings to use AI research\./);
    assert.equal(aiNotice.buttonText, 'Open Settings');
    assert.deepEqual(popupErrors, [], `Unexpected popup errors after AI round-trip: ${popupErrors.join('; ')}`);
    assert.deepEqual(swErrors, [], `Unexpected service worker errors after AI round-trip: ${swErrors.join('; ')}`);
    console.log('4. Verified AI research click round-tripped through worker.js and rendered "Open Settings" notice');

    // 5. Open options/options.html and verify all 4 key forms, commute & vault forms, icon48.png, and real WebCrypto vault cycle.
    const optionsUrl = `chrome-extension://${loadedId}/options/options.html`;
    const { targetId: optionsTargetId } = await cdp.send('Target.createTarget', { url: optionsUrl });
    const optionsErrors = [];
    const optionsSession = await attachTarget(cdp, optionsTargetId, optionsErrors);

    const optionsState = await waitFor(
      async () =>
        cdp.eval(
          optionsSession,
          `(() => {
            const forms = ['places-form', 'commute-form', 'vault-enable-form', 'openai-form', 'anthropic-form', 'gemini-form'];
            const states = ['key-state', 'openai-state', 'anthropic-state', 'gemini-state'];
            const hasForms = forms.every(id => Boolean(document.querySelector('#' + id)));
            const stateTexts = states.map(id => document.querySelector('#' + id)?.textContent?.trim() ?? '');
            const modeValues = [...document.querySelectorAll('#commute-modes input[type="checkbox"]')].map(box => box.value);
            const icon = document.querySelector('header img');
            const iconLoaded = Boolean(icon && icon.complete && icon.naturalWidth > 0);
            if (!hasForms || !iconLoaded || stateTexts.some(text => !text) || modeValues.length !== 6) return null;
            return { formsPresent: hasForms, stateTexts, modeValues, naturalWidth: icon.naturalWidth };
          })()`,
        ),
      'options page render, commute/vault controls, and icon48.png load',
    );

    assert.equal(optionsState.formsPresent, true);
    assert.deepEqual(optionsState.stateTexts, ['No key saved', 'No key saved', 'No key saved', 'No key saved']);
    assert.deepEqual(optionsState.modeValues, ['train', 'bus', 'bike', 'bikeshare', 'walk', 'car']);
    assert.equal(optionsState.naturalWidth, 48);

    // Exercise real Chrome WebCrypto PBKDF2 (600k iterations) + AES-256-GCM vault enable -> lock -> unlock -> reset.
    const vaultCheck = await cdp.eval(
      optionsSession,
      `(async () => {
        await chrome.storage.local.set({ 'settings:placesApiKey': 'AIza-vault-smoke-test' });
        document.querySelector('#vault-new-passphrase').value = 'chrome-vault-passphrase';
        document.querySelector('#vault-confirm-passphrase').value = 'chrome-vault-passphrase';
        document.querySelector('#vault-setup-autolock').value = '15';
        document.querySelector('#vault-enable-form').requestSubmit();

        const deadline = Date.now() + 10000;
        while (Date.now() < deadline) {
          const text = document.querySelector('#vault-state')?.textContent ?? '';
          if (text.includes('Vault unlocked')) break;
          await new Promise(r => setTimeout(r, 50));
        }

        const afterEnableLocal = await chrome.storage.local.get(null);
        const afterEnableSession = await chrome.storage.session.get('vault:unlocked');
        const alarm = await chrome.alarms.get('vault:autoLock');

        document.querySelector('#vault-lock').click();
        const lockDeadline = Date.now() + 5000;
        while (Date.now() < lockDeadline) {
          if ((document.querySelector('#vault-state')?.textContent ?? '').includes('Vault locked')) break;
          await new Promise(r => setTimeout(r, 50));
        }
        const afterLockSession = await chrome.storage.session.get('vault:unlocked');

        document.querySelector('#vault-unlock-passphrase').value = 'chrome-vault-passphrase';
        document.querySelector('#vault-unlock-form').requestSubmit();
        const unlockDeadline = Date.now() + 10000;
        while (Date.now() < unlockDeadline) {
          if ((document.querySelector('#vault-state')?.textContent ?? '').includes('Vault unlocked')) break;
          await new Promise(r => setTimeout(r, 50));
        }
        const afterUnlockSession = await chrome.storage.session.get('vault:unlocked');

        document.querySelector('#vault-reset-unlocked').click();
        const resetDeadline = Date.now() + 5000;
        while (Date.now() < resetDeadline) {
          if ((document.querySelector('#vault-state')?.textContent ?? '').includes('Vault disabled')) break;
          await new Promise(r => setTimeout(r, 50));
        }

        return {
          plainRemovedFromDisk: !('settings:placesApiKey' in afterEnableLocal),
          ciphertextOnDisk: Boolean(afterEnableLocal['settings:vault']?.ciphertext),
          plaintextLeakedInDiskJson: JSON.stringify(afterEnableLocal).includes('AIza-vault-smoke-test'),
          unlockedInSession: afterEnableSession['vault:unlocked']?.secrets?.placesApiKey === 'AIza-vault-smoke-test',
          alarmScheduled: Boolean(alarm && alarm.name === 'vault:autoLock'),
          sessionClearedOnLock: !('vault:unlocked' in afterLockSession),
          restoredOnUnlock: afterUnlockSession['vault:unlocked']?.secrets?.placesApiKey === 'AIza-vault-smoke-test',
        };
      })()`,
    );

    assert.deepEqual(vaultCheck, {
      plainRemovedFromDisk: true,
      ciphertextOnDisk: true,
      plaintextLeakedInDiskJson: false,
      unlockedInSession: true,
      alarmScheduled: true,
      sessionClearedOnLock: true,
      restoredOnUnlock: true,
    });
    assert.deepEqual(optionsErrors, [], `Unexpected options page errors: ${optionsErrors.join('; ')}`);
    console.log('5. Verified options.html forms, commute modes, icon48.png, and real WebCrypto PBKDF2/AES-GCM vault + auto-lock alarm');

    // 5b. Verify remembered Places offices and grouped multi-origin + multi-select commute picker render across popup reopen with zero API calls.
    await cdp.eval(
      swSession,
      `(async () => {
        const stored = await chrome.storage.session.get('draft');
        const sourceKey = stored.draft?.sourceKey ?? ${JSON.stringify(jobPageUrl)};
        await chrome.storage.local.set({
          'settings:commuteOrigins': [
            { id: 'home', label: 'Home', address: 'Clapham Junction, London', placeId: 'ChIJ-home', modes: ['train', 'bike'] },
            { id: 'gym', label: 'Gym', address: 'Waterloo, London', placeId: null, modes: ['bikeshare'] },
          ],
          'settings:placesApiKey': 'AIza-fake-key',
        });
        await chrome.storage.session.set({
          draft: {
            company: 'Subframe Dynamics',
            location: 'London, United Kingdom',
            provider: 'openai',
            clue: '',
            mode: 'places',
            job: null,
            sourceKey,
            placesOffices: [
              {
                name: 'Subframe Dynamics HQ',
                address: '10 Bishopsgate, London EC2N 4BQ',
                placeId: 'place-hq-1',
                city: 'London',
                country: 'United Kingdom',
              },
            ],
            aiAnswer: null,
          },
          'commute:cache:v2': {
            'place:ChIJ-home|train|place:place-hq-1': { status: 'ok', durationSeconds: 1500, distanceMeters: 6400 },
            'place:ChIJ-home|bike|place:place-hq-1': { status: 'ok', durationSeconds: 1200, distanceMeters: 6100 },
            'addr:waterloo, london|train|place:place-hq-1': { status: 'ok', durationSeconds: 900, distanceMeters: 3100 },
            'addr:waterloo, london|bike|place:place-hq-1': { status: 'ok', durationSeconds: 720, distanceMeters: 2900 },
          },
        });
      })()`,
    );

    const popupUrl = `chrome-extension://${loadedId}/popup/popup.html`;
    const { targetId: reopenedPopupTargetId } = await cdp.send('Target.createTarget', { url: popupUrl });
    const reopenedPopupErrors = [];
    const reopenedPopupSession = await attachTarget(cdp, reopenedPopupTargetId, reopenedPopupErrors);

    const rememberedState = await waitFor(
      async () =>
        cdp.eval(
          reopenedPopupSession,
          `(() => {
            const card = document.querySelector('article');
            const pickers = [...document.querySelectorAll('.mode-picker')];
            if (!card || pickers.length !== 2) return null;
            const summaries = pickers.map(picker => picker.querySelector('summary')?.textContent?.trim() ?? '');
            const modeValues = [...pickers[0].querySelectorAll('input[type="checkbox"]')].map(box => box.value);
            return {
              text: card.textContent ?? '',
              summaries,
              modeValues,
            };
          })()`,
        ),
      'reopened popup remembered Places office and per-origin multi-select commute pickers',
    );

    assert.match(rememberedState.text, /Subframe Dynamics HQ/);
    assert.match(rememberedState.text, /10 Bishopsgate, London EC2N 4BQ/);
    assert.deepEqual(rememberedState.summaries, ['Train, Bike', 'Bikeshare']);
    assert.deepEqual(rememberedState.modeValues, ['train', 'bus', 'bike', 'bikeshare', 'walk', 'car']);
    assert.deepEqual(reopenedPopupErrors, [], `Unexpected reopened popup errors: ${reopenedPopupErrors.join('; ')}`);
    console.log('5b. Verified remembered Places office card and per-origin multi-select 6-mode commute pickers on popup reopen');

    // 6. Execute compiled dist/extract/snapshot.js + dist/core/listing.js in real Blink/V8 DOM on LinkedIn fixtures.
    const fixtures = [
      {
        name: 'signed-in /jobs/view/ outer <section>',
        url: `${origin}/fixture/view`,
        topUrl: 'https://www.linkedin.com/jobs/view/4488969122/',
        expected: {
          company: 'Ticketmaster',
          location: 'United Kingdom (Remote)',
          workplaceType: 'Remote',
          sourceKey: 'linkedin:4488969122',
          source: 'linkedin-dom',
        },
      },
      {
        name: '/jobs/search-results/ split-pane',
        url: `${origin}/fixture/search-results`,
        topUrl: 'https://www.linkedin.com/jobs/search-results/?currentJobId=4399001122',
        expected: {
          company: 'cord',
          location: 'London Area, United Kingdom',
          workplaceType: 'Hybrid',
          sourceKey: 'linkedin:4399001122',
          source: 'linkedin-dom',
        },
      },
      {
        name: '/jobs/search-results/?keywords=EXPEDIA 25-card searched term',
        url: `${origin}/fixture/searched-term`,
        topUrl: 'https://www.linkedin.com/jobs/search-results/?currentJobId=4489805344&keywords=EXPEDIA',
        maxMs: 50,
        expected: {
          company: 'Expedia Group',
          location: 'London, England, United Kingdom',
          workplaceType: 'On-site',
          sourceKey: 'linkedin:4489805344',
          source: 'linkedin-dom',
        },
      },
    ];

    for (const fixture of fixtures) {
      const { targetId: fixtureTargetId } = await cdp.send('Target.createTarget', { url: fixture.url });
      const fixtureErrors = [];
      const fixtureSession = await attachTarget(cdp, fixtureTargetId, fixtureErrors);

      await waitFor(
        async () => cdp.eval(fixtureSession, `document.readyState === 'complete'`),
        `fixture ${fixture.name} ready`,
      );

      const { extracted, elapsedMs } = await cdp.eval(
        fixtureSession,
        `(async () => {
          const { collectPageSnapshot } = await import('/dist/extract/snapshot.js');
          const { inferListingFromSnapshot } = await import('/dist/core/listing.js');
          const isolated = new Function('topUrl', 'return (' + collectPageSnapshot.toString() + ')(topUrl);');
          const started = performance.now();
          const snapshot = isolated(${JSON.stringify(fixture.topUrl)});
          const elapsedMs = performance.now() - started;
          return { extracted: inferListingFromSnapshot(snapshot), elapsedMs };
        })()`,
      );

      assert.deepEqual(extracted, fixture.expected, `Fixture ${fixture.name} mismatch`);
      if (fixture.maxMs !== undefined) {
        assert(
          elapsedMs < fixture.maxMs,
          `Fixture ${fixture.name} took ${elapsedMs.toFixed(1)}ms (budget: <${fixture.maxMs}ms)`,
        );
        console.log(`   ${fixture.name}: extracted in ${elapsedMs.toFixed(2)}ms (budget <${fixture.maxMs}ms)`);
      }
      assert.deepEqual(fixtureErrors, [], `Unexpected errors on fixture ${fixture.name}: ${fixtureErrors.join('; ')}`);
    }
    console.log('6. Verified compiled dist/extract/snapshot.js + dist/core/listing.js on all 3 LinkedIn fixtures in Blink/V8 (<50ms budget)');
    console.log('PASS: All real-Chrome MV3 verification checks passed.');
  } finally {
    if (cdp) {
      try {
        await cdp.send('Browser.close');
      } catch {
        // Ignore errors if Chrome already closed.
      }
      cdp.close();
    }
    if (child && child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolveExit) => {
        const timer = setTimeout(() => {
          if (child.exitCode === null) child.kill('SIGKILL');
          resolveExit();
        }, 3000);
        child.once('exit', () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
    server.close();
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

main().catch((error) => {
  process.stderr.write(`FAIL: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(1);
});
