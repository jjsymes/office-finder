# Office Finder

## Project

Office Finder is a Chrome Manifest V3 toolbar extension (`office-finder`) that infers an employer and location from LinkedIn job pages. The toolbar icon activates only on supported LinkedIn job URLs and reads the active tab on demand via `activeTab` and `scripting`. Users open Google Maps links without keys, search Google Places from the popup, or run AI web research directly from the MV3 module service worker.

## Commands

Required CLI tools are Node.js 20 or later, `npm`, `make`, `zip`, and `bash`. Running `make verify-chrome` also requires Google Chrome (override the binary path with `CHROME_BIN`).

| Command | Purpose |
| --- | --- |
| `make check` | Fast quiet inner loop: ESLint, invariants, typecheck, and silent Jest (logs to `.build/logs/check.log`). |
| `make verify` | Full pre-done gate: ESLint, invariants, typecheck, full Jest, and `dist/` build plus `verify-dist.mjs` (logs to `.build/logs/verify.log`). |
| `make test-suite SUITE=<pattern>` | Run one Jest suite pattern and exit non-zero if 0 tests run. |
| `make verify-chrome` | Build `dist/` and run real-Chrome MV3 end-to-end checks via `scripts/verify-chrome.mjs`. |
| `make lint` | Run `eslint . --max-warnings=0` and `scripts/check-invariants.sh`. |
| `make typecheck` | Run `tsc --noEmit` on `tsconfig.json` and `tsconfig.test.json`. |
| `make build` | Compile to `dist/`, copy static files, run `scripts/verify-dist.mjs`, and zip into `build/`. |
| `make icons` | Regenerate the four PNG icons in `icons/` using `scripts/generate-icons.mjs`. |

Raw test targets are `make test`, `make test-watch`, and `make coverage`.

## Architecture and boundaries

Dependencies point inward from Chrome extension shells to pure TypeScript modules:

```text
src/popup/, src/options/, src/background/   (Chrome API shells and UI)
                  |
                  v
    src/sources/, src/extract/              (HTTP adapters and DOM snapshot)
                  |
                  v
      src/core/, src/shared/                (Pure domain logic and config)
```

Executable checks in `eslint.config.mjs` and `scripts/check-invariants.sh` enforce these boundaries:

- `src/core/` and `src/shared/` never import from `sources/`, `extract/`, `background/`, `popup/`, or `options/`.
- `src/sources/` never imports from `extract/`, `background/`, `popup/`, or `options/`.
- `src/extract/` never imports from `sources/`, `background/`, `popup/`, or `options/`.
- `src/background/` never imports from `popup/` or `options/`.
- `src/core/`, `src/shared/`, `src/sources/`, and `src/extract/` cannot reference the `chrome` global.
- Every relative import in `src/**/*.ts` ends with `.js` for Chrome's native ESM loader, and `src/**/*.ts` forbids `node:*` imports, `console.*`, `any`, `@ts-ignore`, `@ts-nocheck`, and direct `innerHTML` or `outerHTML` assignment (only `template.innerHTML` is allowed inside `src/popup/google.ts`).
- `tests/**/*.ts` forbids `.only`, `fit`, and `fdescribe`.
- `AGENTS.md` stays a symlink to `CLAUDE.md`, `manifest.json` and `src/` forbid `127.0.0.1` and `serve-ai`, and `icons/` holds only `icon16.png`, `icon32.png`, `icon48.png`, and `icon128.png`.

## Scoped docs

Read these documents only when working in their area:

| Document | When to read |
| --- | --- |
| [docs/architecture/statecharts.md](docs/architecture/statecharts.md) | Changing AI job queueing, timeouts, popup state transitions, or draft persistence. |
| [.agents/skills/verify-office-finder/SKILL.md](.agents/skills/verify-office-finder/SKILL.md) | Verifying the built extension in Chrome or capturing LinkedIn DOM evidence. |

## Non-negotiable invariants

These rules require engineering judgment and cannot be fully linted:

- Never start an AI API request automatically on popup open, typing, mode switch, retry, or fallback (AI research requires an explicit button click). Google Places auto-search may run at most once on mount for a newly detected non-remote listing in Places mode when a Places API key and permission are active and unlocked; never auto-search on typing, mode switch, remote roles, locked vault, or reopening the same listing.
- Keep `chrome.permissions.request()` as the first `await` in a user gesture handler (`src/options/options.ts`), or Chrome drops the gesture and rejects the prompt.
- Keep `collectPageSnapshot()` in `src/extract/snapshot.ts` completely self-contained with zero runtime imports, because `chrome.scripting.executeScript` serializes only that function body.
- Never ship LinkedIn DOM extraction changes based only on invented fixtures when live LinkedIn DOM can be inspected.

## Testing policy and proof

Run `make check` during the edit loop and `make test-suite SUITE=<pattern>` when iterating on a single test file. Before claiming work is done, run `make verify` and confirm exit code 0 with zero warnings. For popup, options, manifest, service worker, or extraction changes, also run `make verify-chrome` to prove the built `dist/` bundle works in real Chrome. Never claim done from compilation alone.

## Ratchet rule

When a mistake happens twice, encode the prevention in `eslint.config.mjs`, `scripts/check-invariants.sh`, TypeScript types, or a Jest test instead of adding another paragraph to `CLAUDE.md`.
