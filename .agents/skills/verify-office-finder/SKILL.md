---
name: verify-office-finder
description: Verify the Office Finder Chrome MV3 extension against real Chrome, validate popup and options behavior, and capture read-only LinkedIn DOM evidence.
---

# Verify Office Finder

Use this skill after changing extension UI, manifest permissions, service worker logic, or LinkedIn DOM extraction.

## Launch and verification recipe

1. Run the deterministic build and unit-test gate:
   ```bash
   make verify
   ```
2. Run the real-Chrome MV3 verification script against the built `dist/` bundle:
   ```bash
   make verify-chrome
   ```
   Set `CHROME_BIN=/path/to/chrome` if Chrome is not at the default macOS or Linux location.
3. For manual inspection in your regular Chrome window, open `chrome://extensions`, turn on **Developer mode**, load `dist/` unpacked, and click the reload button on **Office Finder** after each `make build`.

## Feature map

| Area | How to reach it | Observable proof |
| --- | --- | --- |
| LinkedIn `/jobs/search-results/` split-pane | Open a LinkedIn `/jobs/search-results/?currentJobId=...` page (including searched terms like `?keywords=EXPEDIA`) and click the **Office Finder** icon. | Popup pre-fills `#company` and `#location` from the selected detail pane in under 50 ms, ignores unselected cards and `99+ results` noise, and falls back to the active SDUI card (`componentkey="job-card-component-ref-<id>"`) when needed. |
| LinkedIn `/jobs/view/` and other job URLs | Open `/jobs/view/<id>/`, `/jobs/<slug>-jobs*`, or `/company/*/jobs/?currentJobId=...` and click the **Office Finder** icon. | Popup pre-fills `#company` and `#location` from the job header card (including single outer `<section>`, already-saved/closed jobs, open shadow roots, and interop iframes) and ignores `About the job`, alumni, and `More jobs` blocks. |
| LinkedIn-only toolbar action state | Open any non-LinkedIn tab (for example, `http://127.0.0.1` or `https://example.com`) and a supported LinkedIn job tab. | `chrome.action.isEnabled(tabId)` is `false` on non-LinkedIn pages and `true` only on supported LinkedIn job URLs defined in `src/shared/supported-pages.ts`. |
| Google Places lookup & session persistence | Open the popup in **Google Places** mode and click **Find offices** (or open on a newly detected non-remote listing with an active key). | Without a Places key, the popup shows the **Set up Google Places** notice and **Search Google Maps** link without network calls. With a key, offices render and remain remembered across popup closes on the same listing. |
| Per-origin commute estimates | Configure one or more labeled starting locations with per-origin default modes in Settings and view offices in the popup. | Office cards group travel times by origin with indented selected modes and per-origin multi-select mode pickers, fetching only checked uncached modes (next Tuesday 09:00 local time for train/bus, fastest alternative route for bike/bikeshare). |
| Direct AI research in MV3 worker | Switch to **AI research**, pick OpenAI, Anthropic, or Google Gemini, and click **Research with AI**. | Popup sends `research:start` and `research:status` messages to `background/worker.js`. Without a saved key or permission, it renders the **Open Settings** notice with zero external network calls. |
| Settings, vault, and storage hardening | Click **Settings** in the popup or open `options/options.html`. | Page renders all key forms, the multi-origin commute form with autocomplete, the WebCrypto PBKDF2/AES-GCM vault (enable, lock, unlock, auto-lock alarm, reset), `icons/icon48.png` (`naturalWidth === 48`), `TRUSTED_CONTEXTS` storage isolation, and zero console or CSP errors. |

## Evidence capture

- Run `make verify-chrome` as the primary automated proof. It loads `dist/` unpacked in real Chrome, verifies the pinned extension ID, service worker action state, `activeTab` + `allFrames` popup pre-fill, popup-to-worker AI messaging, `options.html` rendering, and compiled `dist/extract/snapshot.js` + `dist/core/listing.js` execution in Blink/V8.
- When debugging a real LinkedIn layout change, inspect the live LinkedIn DOM in read-only mode only. Never click **Apply**, **Easy Apply**, or **Save**, and never trigger paid Places or AI API requests without explicit user approval.
- Save any temporary DOM dumps, logs, or screenshots under `.build/captures/` (ignored by `.gitignore` via `.build/`).
