# Office Finder

A Chrome Manifest V3 toolbar extension for working out where a LinkedIn job might be based and estimating commute times from your saved starting locations. The toolbar icon activates only on supported LinkedIn job pages (`/jobs/view/...`, `/jobs/search`, `/jobs/search-results`, `/jobs/collections`, `/jobs/recommended`, `/jobs/explore`, `/jobs/<slug>-jobs*`, or any LinkedIn URL with `currentJobId` / `selectedJobId`) and stays disabled everywhere else. When you open the popup, it reads the active tab on demand to pre-fill the employer and advertised location without injecting persistent content scripts.

## Try it

1. Use Node.js 20 or later, `npm`, `make`, and `zip`. Run `make install`, then `make build`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the project's `dist/` folder.
4. Pin **Office Finder** in Chrome's Extensions menu.
5. Open any supported LinkedIn job listing and click **Office Finder** to pre-fill the company and location, or edit them manually.

**Search Google Maps** works without keys. **Find offices** runs a Google Places search (and automatically searches once on newly detected non-remote listings when a Google Maps key is active and unlocked). **AI research** calls your selected AI provider directly from the extension's background service worker on explicit click only. Found offices stay remembered in RAM-only `chrome.storage.session` until you open a different listing, edit company/location, or click **Clear**.

Use the actual employer when a recruiter posts the job. Paste a city, metro area, or postcode to narrow the search. The popup skips searches for locations marked remote. An office listing alone cannot confirm which building a particular team uses.

## Configure Google Places & Routes

1. [Enable Places API (New)](https://console.cloud.google.com/apis/library/places.googleapis.com) on a billed Google Cloud project (see the [Places API (New) setup guide](https://developers.google.com/maps/documentation/places/web-service/get-api-key)). If you also want commute time and distance, enable [Routes API](https://console.cloud.google.com/apis/library/routes.googleapis.com) on the same project. Each API must be enabled first or it will not appear in the **Select API restrictions** dropdown.
2. Create an API key in [Google Cloud Credentials](https://console.cloud.google.com/apis/credentials) with these settings:
   - **API restrictions.** Select **Restrict key** and choose **Places API (New)** (`places.googleapis.com`), plus **Routes API** (`routes.googleapis.com`) if using commute times. Do not select legacy APIs or other Maps APIs.
   - **Application restrictions.** Leave set to **None**. Chrome extension popup requests use the `chrome-extension://` scheme, which Google Cloud HTTP referrer restrictions reject.
   - **Quotas and billing.** Set daily quotas in [Places Quotas](https://console.cloud.google.com/apis/api/places.googleapis.com/quotas) (`SearchTextRequest` and `AutocompletePlacesRequest`) and [Routes Quotas](https://console.cloud.google.com/apis/api/routes.googleapis.com/quotas) (`ComputeRouteMatrix` and `ComputeRoutes`) to cap spend inside the monthly free tiers, and add a monthly budget alert in a dedicated project.
3. In **Office Finder**, open **Settings**. Paste the key into **Google Maps API key**, select **Save key**, and approve access to `places.googleapis.com`.
4. Optionally add up to 5 labeled starting locations (with live Google Places Autocomplete and per-location default transport modes) under **Commute time & distance** and approve access to `routes.googleapis.com`.

### Commute estimates

- Each office card (up to 5 offices) groups travel time and distance by starting location with each origin's selected transport modes indented underneath and an inline multi-select mode picker (**Train**, **Bus**, **Bike**, **Bikeshare**, **Walk**, **Car**).
- Only checked, uncached modes for each origin are fetched and cached in RAM-only `chrome.storage.session`.
- **Train** and **Bus** schedule `departureTime` for next Tuesday at 09:00 local time.
- **Bike** uses `computeRoutes` with `computeAlternativeRoutes: true` (Essentials tier) to choose the fastest suggested cycling route; **Bikeshare** reuses that cached cycling route plus an estimated dock-walk overhead (+6 min / +400 m) with zero extra API calls.

## Optional passphrase vault

Under **Passphrase vault (optional)** in Settings, you can encrypt all four saved API keys (Google Maps, OpenAI, Anthropic, and Google Gemini) on disk with WebCrypto PBKDF2-HMAC-SHA256 (600,000 iterations) and AES-256-GCM:

- Neither your passphrase nor the derived AES key is hardcoded or stored anywhere.
- Plaintext keys are removed from `chrome.storage.local`; unlocked keys live only in `TRUSTED_CONTEXTS`-restricted, RAM-only `chrome.storage.session` until Chrome closes, you click **Lock**, or the optional auto-lock timer (`chrome.alarms` + expiry check) fires.

## Configure optional AI research

AI research runs directly from the extension with no local server. It uses your own developer API keys. A consumer chat subscription or browser login does not configure these API adapters.

| Popup selection | Optional host permission | Search integration |
| --- | --- | --- |
| OpenAI | `https://api.openai.com/*` | [Responses API web search](https://developers.openai.com/api/docs/guides/tools-web-search) |
| Anthropic | `https://api.anthropic.com/*` | [Claude Messages with web search](https://platform.claude.com/docs/en/agents-and-tools/tool-use/web-search-tool) |
| Google Gemini | `https://generativelanguage.googleapis.com/*` | [Gemini with Google Search](https://aistudio.google.com/docs/google-search) |

1. In **Office Finder**, open **Settings**.
2. Paste an API key for OpenAI, Anthropic, or Google Gemini, then select **Save key** and approve Chrome's optional host permission for that provider. Set spend limits or quotas in your provider dashboard.
3. In the popup, choose **AI research**, select the matching provider, and optionally enter a short clue, such as a station or team name. Omit private details.
4. Select **Research with AI** to send the company, location, and clue to that provider. The provider gathers candidate offices and runs follow-up verification searches before answering. Each check can incur token and search charges.

The popup never forwards Places results to an AI provider, never starts AI research automatically, and never retries or falls back across providers. Research runs inside the Manifest V3 background service worker and persists completed answers in Chrome session storage for 15 minutes.

### Privacy and troubleshooting

- Active-tab reading uses `activeTab` and `scripting` only when you open the popup. `manifest.json` declares `host_permissions` solely for `https://*.linkedin.com/*` so the background service worker can enable or disable the toolbar icon across LinkedIn job navigation without requesting broad `tabs` permission across other sites.
- Both `chrome.storage.local` and `chrome.storage.session` are restricted to `TRUSTED_CONTEXTS` so untrusted content scripts cannot read extension storage.
- Removing a key in Settings also revokes that provider's optional host permission; removing the last starting location revokes `https://routes.googleapis.com/*`.
- Form entries, remembered listing results, commute cache, unlocked vault keys, and completed AI checks live in RAM-only `chrome.storage.session`.
- The manifest's public key keeps the unpacked extension ID stable.

## Development

Required CLI tools are Node.js 20 or later, `npm`, `make`, `zip`, and `bash`, plus Google Chrome for `make verify-chrome`.

- `make check`: fast quiet inner loop (ESLint, architectural invariants, TypeScript typecheck, and silent Jest).
- `make verify`: full pre-done gate (ESLint, invariants, typecheck, full Jest, and `dist/` build verification).
- `make test-suite SUITE=<name>`: run one Jest suite pattern and exit non-zero if 0 tests match.
- `make verify-chrome`: build `dist/` and verify the unpacked MV3 extension in real Google Chrome.
- `make lint`: run `eslint . --max-warnings=0` and `scripts/check-invariants.sh`.
- `make build`: compile `dist/` and create the release zip in `build/`. Run `make` to list all targets.

Reload `dist/` in `chrome://extensions` after running `make build`.
