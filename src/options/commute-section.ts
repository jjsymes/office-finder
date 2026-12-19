import type { SettingsStore } from '../background/storage.js';
import {
  DEFAULT_COMMUTE_MODE,
  DEFAULT_ORIGIN_LABEL,
  MAX_COMMUTE_ORIGINS,
  normaliseCommuteModes,
  originCacheKey,
  type CommuteMode,
  type CommuteOrigin,
} from '../core/commute.js';
import { PLACES_ORIGIN, ROUTES_ORIGIN } from '../shared/permissions.js';
import { autocompletePlaces, type PlaceSuggestion } from '../sources/places.js';
import { createModeCheckboxes, elementById } from './dom.js';

const AUTOCOMPLETE_DEBOUNCE_MS = 350;
const AUTOCOMPLETE_TIMEOUT_MS = 8_000;
const MIN_AUTOCOMPLETE_LENGTH = 3;

export interface CommuteSectionContext {
  settings: SettingsStore;
  announce: (message: string) => void;
}

export function bindCommuteSection(ctx: CommuteSectionContext): () => Promise<void> {
  const form = elementById<HTMLFormElement>('commute-form');
  const labelInput = elementById<HTMLInputElement>('commute-label');
  const originInput = elementById<HTMLInputElement>('commute-origin');
  const suggestionsList = elementById<HTMLUListElement>('commute-suggestions');
  const validBadge = elementById<HTMLElement>('commute-valid');
  const saveButton = elementById<HTMLButtonElement>('commute-save');
  const commuteState = elementById<HTMLElement>('commute-state');
  const originsList = elementById<HTMLUListElement>('commute-list');
  const modesContainer = elementById<HTMLElement>('commute-modes');

  let savedOrigins: CommuteOrigin[] = [];
  let newOriginModes: CommuteMode[] = [DEFAULT_COMMUTE_MODE];
  let selectedPlaceId: string | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let activeFetchController: AbortController | null = null;
  let autocompleteToken = 0;

  const newOriginPicker = createModeCheckboxes(newOriginModes, (mode, checked) => {
    const next = checked
      ? normaliseCommuteModes([...newOriginModes, mode])
      : newOriginModes.filter((candidate) => candidate !== mode);
    if (next.length === 0) return;
    newOriginModes = normaliseCommuteModes(next);
    newOriginPicker.sync(newOriginModes);
  });
  modesContainer.append(newOriginPicker.fragment);

  function hideSuggestions(): void {
    suggestionsList.hidden = true;
    suggestionsList.replaceChildren();
    originInput.setAttribute('aria-expanded', 'false');
  }

  function setVerifiedPlace(placeId: string | null): void {
    selectedPlaceId = placeId;
    validBadge.textContent = placeId ? '✓ Verified Google Maps location' : '';
    validBadge.hidden = !placeId;
  }

  function selectSuggestion(suggestion: PlaceSuggestion, focusInput: boolean): void {
    originInput.value = suggestion.text;
    setVerifiedPlace(suggestion.placeId);
    hideSuggestions();
    if (focusInput) originInput.focus();
  }

  function renderSuggestions(suggestions: readonly PlaceSuggestion[]): void {
    suggestionsList.replaceChildren();
    if (suggestions.length === 0) return hideSuggestions();

    for (const suggestion of suggestions) {
      const item = document.createElement('li');
      item.setAttribute('role', 'none');
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('role', 'option');
      button.textContent = suggestion.text;
      button.addEventListener('mousedown', (event) => {
        event.preventDefault();
        selectSuggestion(suggestion, false);
      });
      button.addEventListener('click', () => selectSuggestion(suggestion, true));
      item.append(button);
      suggestionsList.append(item);
    }
    suggestionsList.hidden = false;
    originInput.setAttribute('aria-expanded', 'true');
  }

  async function runAutocomplete(query: string): Promise<void> {
    const token = ++autocompleteToken;
    activeFetchController?.abort();
    const trimmed = query.trim();
    if (trimmed.length < MIN_AUTOCOMPLETE_LENGTH) return hideSuggestions();

    const key = await ctx.settings.placesApiKey();
    if (token !== autocompleteToken) return;
    if (!key || !(await chrome.permissions.contains({ origins: [PLACES_ORIGIN] }))) {
      return hideSuggestions();
    }

    const controller = new AbortController();
    activeFetchController = controller;
    const timeout = setTimeout(() => controller.abort(), AUTOCOMPLETE_TIMEOUT_MS);
    try {
      const suggestions = await autocompletePlaces(trimmed, key, async (url, init) => {
        const response = await fetch(url, {
          ...init,
          signal: controller.signal,
          redirect: 'error',
          cache: 'no-store',
        });
        if (!response.ok) throw new Error('Places autocomplete request failed.');
        return response.json();
      });
      if (token === autocompleteToken) renderSuggestions(suggestions);
    } catch {
      if (token === autocompleteToken) hideSuggestions();
    } finally {
      clearTimeout(timeout);
    }
  }

  function buildOriginRow(origin: CommuteOrigin): HTMLLIElement {
    const item = document.createElement('li');
    item.className = 'origin-item';

    const topRow = document.createElement('div');
    topRow.className = 'origin-top';
    const meta = document.createElement('div');
    meta.className = 'origin-meta';
    const title = document.createElement('div');
    title.className = 'origin-title';
    title.textContent = origin.label;
    if (origin.placeId) {
      const tag = document.createElement('span');
      tag.className = 'origin-tag';
      tag.textContent = 'Verified';
      title.append(tag);
    }
    const address = document.createElement('div');
    address.className = 'origin-address';
    address.textContent = origin.address;
    meta.append(title, address);

    const removeButton = document.createElement('button');
    removeButton.type = 'button';
    removeButton.className = 'quiet';
    removeButton.textContent = 'Remove';
    removeButton.setAttribute('aria-label', `Remove ${origin.label}`);
    removeButton.addEventListener('click', () => {
      void removeOrigin(origin.id).catch(() => ctx.announce('Could not remove starting location.'));
    });
    topRow.append(meta, removeButton);

    const modesRow = document.createElement('div');
    modesRow.className = 'origin-modes';
    modesRow.setAttribute('role', 'group');
    modesRow.setAttribute('aria-label', `Default transport modes for ${origin.label}`);
    const rowPicker = createModeCheckboxes(origin.modes, (mode, checked) => {
      void updateOriginModes(origin.id, mode, checked).catch(() =>
        ctx.announce(`Could not update transport modes for "${origin.label}".`),
      );
    });
    modesRow.append(rowPicker.fragment);

    item.append(topRow, modesRow);
    return item;
  }

  async function updateOriginModes(originId: string, toggled: CommuteMode, checked: boolean): Promise<void> {
    const updated = savedOrigins.map((origin) => {
      if (origin.id !== originId) return origin;
      const next = checked
        ? normaliseCommuteModes([...origin.modes, toggled])
        : origin.modes.filter((candidate) => candidate !== toggled);
      return next.length === 0 ? origin : { ...origin, modes: normaliseCommuteModes(next) };
    });
    await ctx.settings.saveCommuteOrigins(updated);
    await showCommuteState();
    const target = updated.find((origin) => origin.id === originId);
    if (target) ctx.announce(`Updated default transport modes for "${target.label}".`);
  }

  async function showCommuteState(): Promise<void> {
    const [origins, hasRoutesPermission] = await Promise.all([
      ctx.settings.commuteOrigins(),
      chrome.permissions.contains({ origins: [ROUTES_ORIGIN] }),
    ]);
    savedOrigins = origins;
    originsList.replaceChildren(...savedOrigins.map(buildOriginRow));
    saveButton.disabled = savedOrigins.length >= MAX_COMMUTE_ORIGINS;
    commuteState.textContent = formatCommuteCountLabel(savedOrigins.length, hasRoutesPermission);
  }

  async function addOrigin(): Promise<void> {
    const address = originInput.value.trim();
    if (!address) return ctx.announce('Enter a starting location first.');
    if (savedOrigins.length >= MAX_COMMUTE_ORIGINS) {
      return ctx.announce(`You can save up to ${MAX_COMMUTE_ORIGINS} starting locations.`);
    }
    const label =
      labelInput.value.trim() ||
      (savedOrigins.length === 0 ? DEFAULT_ORIGIN_LABEL : `Location ${savedOrigins.length + 1}`);
    const candidateKey = originCacheKey({ address, placeId: selectedPlaceId });
    if (savedOrigins.some((existing) => originCacheKey(existing) === candidateKey)) {
      return ctx.announce('That starting location is already in your list.');
    }
    // Must be the first await: Chrome only shows the permission prompt during the click's user gesture.
    const granted = await chrome.permissions.request({ origins: [ROUTES_ORIGIN] });
    if (!granted) {
      return ctx.announce('Permission to contact Google Routes was declined, so the starting location was not saved.');
    }

    const nextOrigin: CommuteOrigin = {
      id: crypto.randomUUID(),
      label,
      address,
      placeId: selectedPlaceId,
      modes: [...newOriginModes],
    };
    await ctx.settings.saveCommuteOrigins([...savedOrigins, nextOrigin]);
    labelInput.value = '';
    originInput.value = '';
    setVerifiedPlace(null);
    hideSuggestions();
    await showCommuteState();
    ctx.announce(`Added "${label}" to starting locations.`);
  }

  async function removeOrigin(id: string): Promise<void> {
    const remaining = savedOrigins.filter((origin) => origin.id !== id);
    await ctx.settings.saveCommuteOrigins(remaining);
    if (remaining.length === 0) await chrome.permissions.remove({ origins: [ROUTES_ORIGIN] });
    await showCommuteState();
    ctx.announce('Starting location removed.');
  }

  bindAutocompleteEvents(originInput, suggestionsList, {
    onInput(value) {
      setVerifiedPlace(null);
      if (debounceTimer) clearTimeout(debounceTimer);
      if (value.trim().length < MIN_AUTOCOMPLETE_LENGTH) {
        autocompleteToken += 1;
        activeFetchController?.abort();
        hideSuggestions();
        return;
      }
      debounceTimer = setTimeout(() => void runAutocomplete(value), AUTOCOMPLETE_DEBOUNCE_MS);
    },
    onClose: hideSuggestions,
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void addOrigin().catch(() => ctx.announce('Could not save the starting location. Check Chrome permissions.'));
  });

  return showCommuteState;
}

function formatCommuteCountLabel(count: number, hasRoutesPermission: boolean): string {
  if (count === 0) return 'No starting locations saved';
  if (!hasRoutesPermission) return 'Add a location again to grant Google Routes access';
  const noun = count === 1 ? 'starting location' : 'starting locations';
  return `${count} ${noun} saved (max ${MAX_COMMUTE_ORIGINS})`;
}

function bindAutocompleteEvents(
  input: HTMLInputElement,
  list: HTMLUListElement,
  handlers: { onInput: (value: string) => void; onClose: () => void },
): void {
  input.addEventListener('input', () => handlers.onInput(input.value));

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      handlers.onClose();
    } else if (event.key === 'ArrowDown' && !list.hidden) {
      const firstOption = list.querySelector<HTMLButtonElement>('button');
      if (firstOption) {
        event.preventDefault();
        firstOption.focus();
      }
    }
  });

  list.addEventListener('keydown', (event) => {
    const buttons = [...list.querySelectorAll<HTMLButtonElement>('button')];
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') {
      handlers.onClose();
      input.focus();
    } else if (event.key === 'ArrowDown' && index >= 0 && index + 1 < buttons.length) {
      event.preventDefault();
      buttons[index + 1]?.focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (index > 0) buttons[index - 1]?.focus();
      else input.focus();
    }
  });

  document.addEventListener('click', (event) => {
    const target = event.target as Node | null;
    if (target && !input.contains(target) && !list.contains(target)) {
      handlers.onClose();
    }
  });
}
