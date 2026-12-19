import type { VaultStatus } from '../background/storage.js';
import { normaliseCommuteModes, type CommuteMode, type CommuteOrigin } from '../core/commute.js';
import { parseJobLocation } from '../core/job-location.js';
import type { InferredListing } from '../core/listing.js';
import { buildMapsUrl } from '../core/maps.js';
import type { Office } from '../core/office.js';
import { normaliseCompanyName } from '../core/page.js';
import type { RouteDestination } from '../sources/routes.js';
import { isProvider, providers, type Answer, type Query } from './research.js';
import {
  notice,
  showAnswer,
  showPlaces,
  type CommuteDisplayState,
  type CommuteRenderContext,
} from './results.js';
import type { Draft, Mode, popupServices } from './services.js';

type Services = typeof popupServices;
type Panel =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'places'; offices: Office[] }
  | { kind: 'ai'; answer: Answer }
  | { kind: 'notice'; content: HTMLElement };

const RESEARCH_POLL_TIMEOUT_MS = 90_000;
const RESEARCH_POLL_INTERVAL_MS = 1_200;

export async function mountPopup(services: Services): Promise<void> {
  const dom = queryPopupElements();
  const panels: Record<Mode, Panel> = { places: { kind: 'idle' }, ai: { kind: 'idle' } };
  let mode: Mode = 'places';
  let job: string | null = null;
  let sourceKey: string | null = null;
  let autofilled = false;
  let vaultStatus: VaultStatus = 'disabled';
  let defaultOrigins: CommuteOrigin[] = [];
  let commuteModeOverrides: Record<string, CommuteMode[]> = {};
  let commuteState: CommuteDisplayState = { kind: 'loading' };
  let commuteRequestToken = 0;
  let openPickerKey: string | null = null;

  for (const [id, name] of Object.entries(providers)) dom.provider.add(new Option(name, id));
  const [draft, detected, initialVaultStatus, initialOrigins, canAutoSearchPlaces] = await Promise.all([
    services.restore(),
    services.detectListing().catch(() => null),
    services.vaultStatus().catch((): VaultStatus => 'disabled'),
    services.commuteOrigins().catch((): CommuteOrigin[] => []),
    services.hasPlacesKey().catch(() => false),
  ]);
  vaultStatus = initialVaultStatus;
  defaultOrigins = initialOrigins;

  let detectedFreshListing = false;
  if (detected && (!draft || draft.sourceKey !== detected.sourceKey)) {
    applyDetected(detected, draft);
    detectedFreshListing = true;
    await save();
  } else if (draft) {
    restore(draft);
  }

  dom.settings.onclick = services.openSettings;
  dom.clear.onclick = reset;
  dom.lockButton.onclick = handleLockVault;
  dom.vaultBar.onsubmit = (event) => {
    event.preventDefault();
    void handleUnlockVault();
  };
  dom.placesTab.onclick = () => switchMode('places');
  dom.aiTab.onclick = () => switchMode('ai');
  dom.form.oninput = edit;
  dom.form.onsubmit = (event) => {
    event.preventDefault();
    if (mode === 'places') search();
  };
  dom.submit.onclick = () => {
    if (mode === 'ai' && dom.form.reportValidity()) search();
  };

  render();
  if (shouldAutoSearchPlaces(detectedFreshListing, detected, mode, vaultStatus, canAutoSearchPlaces, dom.location.value)) {
    const query = readQuery();
    if (query) void lookup('places', query, null);
  } else if (visibleDestinations().length > 0 && defaultOrigins.length > 0) {
    void refreshCommutes();
  }
  if (job && panels.ai.kind !== 'ai') {
    const query = readQuery();
    if (query) void lookup('ai', query, job);
  }

  function effectiveOrigins(): CommuteOrigin[] {
    return defaultOrigins.map((origin) => {
      const override = commuteModeOverrides[origin.id];
      return override ? { ...origin, modes: normaliseCommuteModes(override) } : origin;
    });
  }

  function search(): void {
    if (panels[mode].kind === 'loading') return;
    if (vaultStatus === 'locked') {
      panels[mode] = { kind: 'notice', content: notice('Unlock your API key vault above to run this lookup.') };
      dom.vaultPassphrase.focus();
      render();
      return;
    }
    const query = readQuery();
    if (query) void lookup(mode, query, null);
  }

  function applyDetected(listing: InferredListing, previous: Draft | null): void {
    if (previous) {
      mode = previous.mode;
      dom.provider.value = previous.provider;
    }
    dom.company.value = listing.company ?? '';
    dom.location.value = listing.location ?? '';
    dom.clue.value = '';
    job = null;
    sourceKey = listing.sourceKey;
    panels.places = { kind: 'idle' };
    panels.ai = { kind: 'idle' };
    commuteModeOverrides = {};
    autofilled = true;

    const place = parseJobLocation(dom.location.value, listing.workplaceType);
    if (place?.isRemote) {
      showWarning('Remote role detected on this page. Enter an office location to look for a workplace.');
    } else if (listing.company && !listing.location) {
      showWarning('Company filled from this page. Enter a job location.');
      dom.location.focus();
    } else if (!listing.company && listing.location) {
      showWarning('Job location filled from this page. Enter a company.');
      dom.company.focus();
    }
  }

  function showWarning(message: string): void {
    dom.warning.textContent = message;
    dom.warning.hidden = false;
  }

  function restore(saved: Draft): void {
    dom.company.value = saved.company;
    dom.location.value = saved.location;
    dom.provider.value = saved.provider;
    dom.clue.value = saved.clue;
    mode = saved.mode;
    job = saved.job;
    sourceKey = saved.sourceKey;
    commuteModeOverrides = saved.commuteModeOverrides ? { ...saved.commuteModeOverrides } : {};
    if (saved.placesOffices) panels.places = { kind: 'places', offices: saved.placesOffices };
    if (saved.aiAnswer) panels.ai = { kind: 'ai', answer: saved.aiAnswer };
  }

  function inputs(): Query {
    if (!isProvider(dom.provider.value)) throw new Error('Select a supported AI provider.');
    return {
      company: dom.company.value,
      location: dom.location.value,
      provider: dom.provider.value,
      clue: dom.clue.value,
    };
  }

  function save(): Promise<void> {
    const placesOffices = panels.places.kind === 'places' ? panels.places.offices : null;
    const aiAnswer = panels.ai.kind === 'ai' ? panels.ai.answer : null;
    const overrides = Object.keys(commuteModeOverrides).length > 0 ? commuteModeOverrides : null;
    return services.save({ ...inputs(), mode, job, sourceKey, placesOffices, aiAnswer, commuteModeOverrides: overrides });
  }

  function readQuery(): Query | null {
    const query = inputs();
    const place = parseJobLocation(query.location, null);
    const name = normaliseCompanyName(query.company);
    if (!name || !place || place.isRemote) {
      showWarning(
        place?.isRemote
          ? 'Remote role. Enter an office location to look for a workplace.'
          : 'Enter a company and a job location.',
      );
      return null;
    }
    return { company: name, location: place.rawText, provider: query.provider, clue: query.clue.trim() };
  }

  function reset(): void {
    dom.form.reset();
    job = null;
    sourceKey = null;
    autofilled = false;
    panels.places = panels.ai = { kind: 'idle' };
    mode = 'places';
    dom.warning.hidden = true;
    openPickerKey = null;
    commuteModeOverrides = {};
    commuteRequestToken += 1;
    void services.clear();
    render();
    dom.company.focus();
  }

  function edit(event: Event): void {
    if (event.target === dom.company || event.target === dom.location) panels.places = { kind: 'idle' };
    panels.ai = { kind: 'idle' };
    job = null;
    autofilled = false;
    dom.warning.hidden = true;
    openPickerKey = null;
    commuteRequestToken += 1;
    void save();
    render();
  }

  function switchMode(next: Mode): void {
    mode = next;
    openPickerKey = null;
    void save();
    render();
    if (visibleDestinations().length > 0 && defaultOrigins.length > 0) void refreshCommutes();
  }

  async function handleUnlockVault(): Promise<void> {
    const passphrase = dom.vaultPassphrase.value;
    if (!passphrase) {
      dom.vaultError.textContent = 'Enter your vault passphrase.';
      dom.vaultError.hidden = false;
      return;
    }
    dom.vaultError.hidden = true;
    try {
      await services.unlockVault(passphrase);
      dom.vaultPassphrase.value = '';
      vaultStatus = 'unlocked';
      if (panels.places.kind === 'notice') panels.places = { kind: 'idle' };
      if (panels.ai.kind === 'notice') panels.ai = { kind: 'idle' };
      render();
      if (visibleDestinations().length > 0 && defaultOrigins.length > 0) void refreshCommutes();
    } catch {
      dom.vaultError.textContent = 'Incorrect passphrase. Try again.';
      dom.vaultError.hidden = false;
    }
  }

  function handleLockVault(): void {
    void services.lockVault().then(() => {
      vaultStatus = 'locked';
      commuteRequestToken += 1;
      if (defaultOrigins.length > 0) commuteState = { kind: 'locked' };
      render();
    });
  }

  async function lookup(target: Mode, query: Query, resume: string | null): Promise<void> {
    const pending: Panel = { kind: 'loading' };
    const isCurrent = () => panels[target] === pending;
    panels[target] = pending;
    render();

    let nextPanel: Panel;
    try {
      nextPanel =
        target === 'places'
          ? await resolvePlacesPanel(query, isCurrent)
          : { kind: 'ai', answer: await pollResearchResult(query, resume, isCurrent) };
    } catch (error) {
      if (!isCurrent()) return;
      if (target === 'ai') job = null;
      nextPanel = buildLookupErrorPanel(target, error);
    }

    if (!isCurrent()) return;
    panels[target] = nextPanel;
    await save();
    render();
    if (target === mode && visibleDestinations().length > 0 && defaultOrigins.length > 0) {
      void refreshCommutes();
    }
  }

  async function resolvePlacesPanel(query: Query, isCurrent: () => boolean): Promise<Panel> {
    const offices = await services.findPlaces(query.company, query.location);
    if (!isCurrent()) return { kind: 'idle' };
    if (offices) return { kind: 'places', offices };
    const latestVault = await services.vaultStatus().catch((): VaultStatus => vaultStatus);
    if (!isCurrent()) return { kind: 'idle' };
    vaultStatus = latestVault;
    return vaultStatus === 'locked'
      ? { kind: 'notice', content: notice('Unlock your API key vault above to run this lookup.') }
      : { kind: 'notice', content: missingPlacesNotice(services.openSettings) };
  }

  function buildLookupErrorPanel(target: Mode, error: unknown): Panel {
    const message =
      target === 'ai' && error instanceof Error
        ? error.message
        : 'Places lookup failed. Check your key, billing, and connection, or search Google Maps.';
    if (target === 'ai' && message.includes('Unlock your API key vault')) {
      vaultStatus = 'locked';
    }
    const content =
      target === 'ai' && message.includes('Settings') ? settingsNotice(message, services.openSettings) : notice(message);
    return { kind: 'notice', content };
  }

  async function pollResearchResult(query: Query, resume: string | null, isCurrent: () => boolean): Promise<Answer> {
    let id = resume;
    if (!id) {
      job = crypto.randomUUID();
      await save();
      if (!isCurrent()) throw new Error('Search changed.');
      id = await services.beginResearch(query, job);
      if (!isCurrent()) throw new Error('Search changed.');
      job = id;
      await save();
      render();
    }
    const deadline = Date.now() + RESEARCH_POLL_TIMEOUT_MS;
    while (isCurrent() && Date.now() < deadline) {
      const answer = await services.checkResearch(id);
      if (answer) return answer;
      await new Promise((resolve) => setTimeout(resolve, RESEARCH_POLL_INTERVAL_MS));
    }
    throw new Error('The check timed out. No automatic retry was made.');
  }

  function visibleDestinations(): RouteDestination[] {
    const panel = panels[mode];
    if (panel.kind === 'places') {
      return panel.offices.map((office) => ({ address: office.address, placeId: office.placeId }));
    }
    if (panel.kind === 'ai' && panel.answer.kind === 'offices') {
      return panel.answer.offices.map((office) => ({ address: office.address, placeId: null }));
    }
    return [];
  }

  function handlePickerToggle(pickerKey: string, open: boolean): void {
    if (open) openPickerKey = pickerKey;
    else if (openPickerKey === pickerKey) openPickerKey = null;
  }

  function handleOriginModeToggle(originId: string, toggled: CommuteMode, checked: boolean): void {
    const currentOrigin = effectiveOrigins().find((origin) => origin.id === originId);
    if (!currentOrigin) return;
    const next = checked
      ? normaliseCommuteModes([...currentOrigin.modes, toggled])
      : currentOrigin.modes.filter((candidate) => candidate !== toggled);
    if (next.length === 0) return;
    commuteModeOverrides = { ...commuteModeOverrides, [originId]: normaliseCommuteModes(next) };
    void save();
    if (visibleDestinations().length > 0 && defaultOrigins.length > 0) void refreshCommutes();
    else render();
  }

  async function refreshCommutes(): Promise<void> {
    const destinations = visibleDestinations();
    const activeOrigins = effectiveOrigins();
    if (activeOrigins.length === 0 || destinations.length === 0) return;

    const token = ++commuteRequestToken;
    commuteState = vaultStatus === 'locked' ? { kind: 'locked' } : { kind: 'loading' };
    render();
    if (vaultStatus === 'locked') return;

    const result = await services.fetchCommutes(destinations, activeOrigins);
    if (token !== commuteRequestToken) return;
    if (result.status === 'unconfigured') defaultOrigins = [];
    else if (result.status === 'locked') commuteState = { kind: 'locked' };
    else if (result.status === 'needs-setup') commuteState = { kind: 'needs-setup' };
    else if (result.status === 'error') commuteState = { kind: 'error', message: result.message };
    else commuteState = { kind: 'ready', estimates: result.estimates };
    render();
  }

  function commuteContext(): CommuteRenderContext | null {
    const activeOrigins = effectiveOrigins();
    if (activeOrigins.length === 0) return null;
    return {
      origins: activeOrigins,
      state: commuteState,
      openPickerKey,
      onPickerToggle: handlePickerToggle,
      onOriginModeToggle: handleOriginModeToggle,
      onOpenSettings: services.openSettings,
    };
  }

  function render(): void {
    const ai = mode === 'ai';
    const panel = panels[mode];
    dom.lockButton.hidden = vaultStatus !== 'unlocked';
    dom.vaultBar.hidden = vaultStatus !== 'locked';
    dom.placesTab.setAttribute('aria-pressed', String(!ai));
    dom.aiTab.setAttribute('aria-pressed', String(ai));
    dom.aiInputs.hidden = !ai;
    dom.submit.type = ai ? 'button' : 'submit';
    dom.submit.disabled = panel.kind === 'loading';
    dom.submit.textContent = buttonTitle(mode, panel);

    dom.output.replaceChildren();
    if (panel.kind === 'places') dom.output.append(showPlaces(panel.offices, commuteContext()));
    if (panel.kind === 'ai') dom.output.append(showAnswer(panel.answer, commuteContext()));
    if (panel.kind === 'notice') dom.output.append(panel.content);
    if (panel.kind === 'loading') {
      dom.output.append(
        notice(ai ? 'Checking public sources. You can close this popup and return.' : 'Looking for possible offices…'),
      );
    }

    const place = parseJobLocation(dom.location.value, null);
    const name = normaliseCompanyName(dom.company.value);
    dom.fallback.hidden = ai || !name || !place || place.isRemote;
    if (!dom.fallback.hidden && place) dom.fallback.href = buildMapsUrl(`${name} office, ${place.rawText}`);
    else dom.fallback.removeAttribute('href');
    dom.privacy.textContent = formatPrivacyFooter(ai, autofilled, panel, dom.fallback.hidden);
  }
}

function shouldAutoSearchPlaces(
  detectedFreshListing: boolean,
  detected: InferredListing | null,
  mode: Mode,
  vaultStatus: VaultStatus,
  canAutoSearchPlaces: boolean,
  locationText: string,
): boolean {
  if (!detectedFreshListing || !detected?.company || !detected.location) return false;
  if (mode !== 'places' || vaultStatus === 'locked' || !canAutoSearchPlaces) return false;
  const place = parseJobLocation(locationText, detected.workplaceType);
  return Boolean(place && !place.isRemote);
}

function formatPrivacyFooter(ai: boolean, autofilled: boolean, panel: Panel, fallbackHidden: boolean): string {
  if (ai) return 'Only the selected provider is used.';
  if (autofilled && panel.kind === 'idle') return 'Filled from active tab.';
  return fallbackHidden ? 'Reads the active tab only when opened.' : 'Places only';
}

function buttonTitle(mode: Mode, panel: Panel): string {
  if (panel.kind === 'loading') return mode === 'ai' ? 'Researching…' : 'Searching…';
  if (mode === 'places') return 'Find offices';
  return panel.kind === 'ai' || panel.kind === 'notice' ? 'Research again with AI' : 'Research with AI';
}

function missingPlacesNotice(openSettings: () => void | Promise<void>): HTMLElement {
  const message = notice('Add a Places key for individual addresses, or use the Google Maps link below. ');
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.className = 'quiet';
  settings.textContent = 'Set up Google Places';
  settings.onclick = openSettings;
  message.append(settings);
  return message;
}

function settingsNotice(text: string, openSettings: () => void | Promise<void>): HTMLElement {
  const message = notice(`${text} `);
  const settings = document.createElement('button');
  settings.type = 'button';
  settings.className = 'quiet';
  settings.textContent = 'Open Settings';
  settings.onclick = openSettings;
  message.append(settings);
  return message;
}

function queryPopupElements() {
  return {
    form: field<HTMLFormElement>('search'),
    company: field<HTMLInputElement>('company'),
    location: field<HTMLInputElement>('location'),
    provider: field<HTMLSelectElement>('provider'),
    clue: field<HTMLTextAreaElement>('clue'),
    submit: field<HTMLButtonElement>('submit'),
    fallback: field<HTMLAnchorElement>('fallback'),
    output: field('output'),
    warning: field('notice'),
    privacy: field('privacy'),
    placesTab: field<HTMLButtonElement>('places'),
    aiTab: field<HTMLButtonElement>('ai'),
    aiInputs: field('ai-inputs'),
    settings: field<HTMLButtonElement>('settings'),
    clear: field<HTMLButtonElement>('clear'),
    lockButton: field<HTMLButtonElement>('lock'),
    vaultBar: field<HTMLFormElement>('vault-bar'),
    vaultPassphrase: field<HTMLInputElement>('vault-passphrase'),
    vaultError: field('vault-error'),
  };
}

function field<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.querySelector<T>('#' + id);
  if (!node) throw new Error('Missing popup element ' + id);
  return node;
}
