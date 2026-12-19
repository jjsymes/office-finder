# Architecture statecharts

This document models the two stateful, race-prone subsystems in Office Finder: the MV3 research job controller and the popup lookup and draft controller.

## MV3 research job controller (`src/background/research-jobs.ts`)

`createResearchController` stores jobs under `research:jobs` in `chrome.storage.session` so results survive popup closes and service worker restarts. Every read-modify-write step runs through the `serialized` promise lock, which calls `maintainJobs` before executing the state transition and writes back to `chrome.storage.session` when `maintained || dirty` is true.

```mermaid
stateDiagram-v2
    [*] --> Rejected: start() invalid query or UUID, missing key or origin permission
    [*] --> Pending: start() new job reserved (active < 2 and capacity < 50)
    Pending --> Pending: start() matching requestId or matching pending (provider, query)
    Pending --> Rejected: start() distinct query when active >= 2 or no eviction slot
    Pending --> Complete: searchWithProvider() resolves within 75s
    Pending --> Error: searchWithProvider() throws or AbortSignal.timeout(75s) aborts
    Pending --> Error: maintainJobs() detects age > 90s (SW crash/sleep recovery)
    Complete --> Complete: start() with same requestId returns existing id without fetch
    Error --> Error: start() with same requestId returns existing id without fetch
    Complete --> Evicted: evictToCapacity() removes oldest non-pending job at 50-job cap
    Error --> Evicted: evictToCapacity() removes oldest non-pending job at 50-job cap
    Complete --> Expired: maintainJobs() prunes updatedAt > 15m TTL
    Error --> Expired: maintainJobs() prunes updatedAt > 15m TTL
    Evicted --> [*]
    Expired --> [*]
    Rejected --> [*]
```

### Constants and guards

| Constant | Value | Role |
| --- | --- | --- |
| `MAX_ACTIVE_JOBS` | `2` | Caps simultaneous `pending` jobs across all providers. |
| `MAX_STORED_JOBS` | `50` | Caps entries in `research:jobs`; evicts oldest non-pending entry by `updatedAt`. |
| `REQUEST_TIMEOUT_MS` | `75_000` | Aborts the upstream provider fetch via `AbortSignal.timeout`. |
| `STALE_PENDING_MS` | `90_000` | Converts orphaned `pending` jobs to `error` after a service worker sleep or crash. |
| `JOB_TTL_MS` | `900_000` (15m) | Prunes finished jobs whose `updatedAt` exceeds 15 minutes. |

### What must never happen

- Never start a network request when validation, API key lookup, or `hasOriginPermission` fails.
- Never start a second billable request for an existing `requestId` (whether `pending`, `complete`, or `error`) or an identical in-flight `(provider, query)` tuple, even under concurrent `start()` calls.
- Never exceed `MAX_ACTIVE_JOBS = 2` concurrent `pending` jobs or evict an active `pending` job to make room.
- Never fall back to a different AI provider or leak raw API keys or upstream error bodies in stored error messages.
- Never leave an orphaned `pending` job stuck forever after a service worker termination (must transition to `error` once `now() - createdAt > 90s`).

## Popup lookup and draft controller (`src/popup/view.ts`)

`mountPopup` manages two independent panel state machines (`panels.places` and `panels.ai`), each transitioning across `idle`, `loading`, and a ready state (`places`, `ai`, or `notice`), alongside an optional passphrase vault (`disabled`, `locked`, `unlocked`) and session-cached commute estimates (`commute:cache`). Every `lookup()` allocates a fresh `pending` object token and checks `current() === (panels[target] === pending)` before mutating state after any `await`; every `refreshCommutes()` increments a monotonic `commuteRequestToken` so older mode responses never overwrite newer selections.

```mermaid
stateDiagram-v2
    [*] --> Mount: mountPopup() restores draft, vault status, commute config, and detects active-tab listing
    Mount --> Idle: New sourceKey or no cached results and no pending AI job
    Mount --> Ready: Restored same-sourceKey draft has cached placesOffices or aiAnswer
    Mount --> Loading: Restored same-sourceKey draft has non-null job without cached aiAnswer (resumes AI polling)

    Idle --> Loading: User clicks Find offices (places) or Research with AI (ai)
    Loading --> Ready: Current lookup resolves or errors (saves placesOffices or aiAnswer in session draft)
    Loading --> Idle: User edits inputs or clicks Clear (invalidates pending token)
    Ready --> Loading: User clicks Find offices or Research again with AI
    Ready --> Idle: User edits inputs (places resets on company/location; ai resets on any edit) or clicks Clear
```

### Mount and draft transitions

1. `mountPopup` runs `services.restore()`, `services.detectListing()`, `services.vaultStatus()`, and `services.commuteConfig()` in parallel.
2. If `detected` is non-null and `(!draft || draft.sourceKey !== detected.sourceKey)`, `applyDetected()` fills `company` and `location`, clears `clue`, `job = null`, `placesOffices = null`, and `aiAnswer = null`, preserves `draft.mode` and `draft.provider` if a prior draft existed, and saves the new draft. When `mode === 'places'`, the vault is unlocked/disabled, `services.hasPlacesKey()` is true, and the extracted listing has a valid non-remote query, `mountPopup` automatically runs `lookup('places', query, null)` once for that new listing.
3. Otherwise, if `draft` exists, `restore()` keeps the user's edited fields, `mode`, `provider`, `clue`, `sourceKey`, `job`, and any remembered `placesOffices` or `aiAnswer` in `chrome.storage.session` so reopening the popup after opening a Maps link does not repeat the lookup.
4. If `job` is non-null after mount and `panels.ai` is not already populated with a cached `aiAnswer`, `mountPopup` immediately calls `lookup('ai', query, job)`, which skips `beginResearch()` and polls `checkResearch(job)` every 1,200 ms for up to 90,000 ms.
5. When offices are visible and one or more labeled commute origins are saved in Settings (up to 5), `refreshCommutes()` fetches routes only for the user's currently selected transport modes and up to 5 offices, using `computeRoutes` with `computeAlternativeRoutes: true` to pick the fastest suggested cycling route (`bike` and `bikeshare`) and batched `computeRouteMatrix` for `train`, `bus`, `walk`, and `car` (with `departureTime` set to next Tuesday at 09:00 local time for `train` and `bus`). Results are cached per `(origin, apiMode, destination)` in RAM-only `chrome.storage.session` (`commute:cache:v2`), reusing cached `bike` routes for `bikeshare` without extra API calls.

### What must never happen

- Never trigger `beginResearch()` automatically; never trigger `findPlaces()` on typing, mode switch, remote roles, locked vault, or reopening the same listing.
- Never prefetch unchecked transport modes; only fetch routes for the currently selected modes and only for uncached displayed offices (capped at 5 origins and 5 offices).
- Never allow a double-click while `panels[mode].kind === 'loading'` to launch a second lookup.
- Never let a stale Places, AI, or commute response (or late rejection) overwrite the UI after the user edits inputs, switches transport mode, starts a newer search, or clicks **Clear**.
- Never call `beginResearch()` before saving the generated UUID `job` in `chrome.storage.session`.
- Never keep a stale `job` ID persisted after an AI lookup errors out, so reopening the popup does not retry or resume a failed check.
- Never persist vault passphrases or derived encryption keys to disk or session storage; only ciphertext lives in `chrome.storage.local` and unlocked keys live in RAM-only `chrome.storage.session` until Chrome closes, **Lock** is clicked, or auto-lock expires.
