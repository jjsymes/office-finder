import {
  buildDirectionsUrl,
  COMMUTE_MODE_LABELS,
  COMMUTE_MODES,
  commuteEstimateKey,
  destinationCacheKey,
  formatCommuteSummary,
  formatSelectedModesLabel,
  MAX_COMMUTE_OFFICES,
  type CommuteEstimate,
  type CommuteMode,
  type CommuteOrigin,
  type WaypointLike,
} from '../core/commute.js';
import { buildMapsUrl } from '../core/maps.js';
import type { Office } from '../core/office.js';
import { renderGoogleResult } from './google.js';
import type { Answer, Evidence } from './research.js';

export type CommuteDisplayState =
  | { kind: 'loading' }
  | { kind: 'ready'; estimates: Record<string, CommuteEstimate> }
  | { kind: 'locked' }
  | { kind: 'needs-setup' }
  | { kind: 'error'; message: string };

export interface CommuteRenderContext {
  origins: readonly CommuteOrigin[];
  state: CommuteDisplayState;
  openPickerKey: string | null;
  onPickerToggle: (pickerKey: string, open: boolean) => void;
  onOriginModeToggle: (originId: string, mode: CommuteMode, checked: boolean) => void;
  onOpenSettings: () => void;
}

export function notice(message: string): HTMLElement {
  return element('p', message, 'notice');
}

export function showPlaces(offices: Office[], commute?: CommuteRenderContext | null): HTMLElement {
  if (!offices.length) return notice('No matching office found. Try a wider area, Google Maps, or AI research.');
  const count = offices.length === 1 ? '1 possible office' : `${offices.length} possible offices`;
  const results = renderOfficeList(count, 'The exact workplace is unconfirmed.', offices, commute ?? null);
  results.append(element('p', 'Google Maps', 'attribution'));
  return results;
}

export function showAnswer(answer: Answer, commute?: CommuteRenderContext | null): HTMLElement {
  if (answer.kind === 'google') return renderGoogleResult(answer.result);
  if (!answer.offices.length) return notice('No public source confirmed an office address for this search.');
  return renderOfficeList(
    'Office evidence',
    'Check the linked sources before relying on an address.',
    answer.offices,
    commute ?? null,
  );
}

function renderOfficeList(
  title: string,
  detail: string,
  offices: (Office | Evidence)[],
  commute: CommuteRenderContext | null,
): HTMLElement {
  const section = document.createElement('section');
  section.append(
    element('h2', title),
    element('p', detail, 'subtle'),
    ...offices.map((office, index) => renderOfficeCard(office, index < MAX_COMMUTE_OFFICES ? commute : null)),
  );
  return section;
}

function renderOfficeCard(office: Office | Evidence, commute: CommuteRenderContext | null): HTMLElement {
  const card = document.createElement('article');
  const row = element('div', '', 'row');
  const placeId = 'placeId' in office ? office.placeId : null;
  const map = externalLink('View in Maps ↗', buildMapsUrl(`${office.name}, ${office.address}`, placeId));
  map.setAttribute('aria-label', `View ${office.address} in Google Maps in a new tab`);
  row.append(element('h3', office.name), map);
  card.append(row, element('p', office.address, 'address'));

  if (commute && commute.origins.length > 0) {
    card.append(renderCommuteBox({ address: office.address, placeId }, commute));
  }
  if ('sourceUrl' in office) {
    const source = externalLink(`${new URL(office.sourceUrl).hostname} ↗`, office.sourceUrl);
    card.append(element('p', office.evidence, 'evidence'), source);
  }
  return card;
}

function renderCommuteBox(destination: WaypointLike, commute: CommuteRenderContext): HTMLElement {
  const box = element('div', '', 'commute-box');
  const statusBanner = renderCommuteStatusBanner(commute);
  if (statusBanner) box.append(statusBanner);

  const officeKey = destinationCacheKey(destination.address, destination.placeId);
  const groups = element('ul', '', 'commute-groups');
  for (const origin of commute.origins) {
    groups.append(renderOriginGroup(officeKey, origin, destination, commute));
  }
  box.append(groups);
  return box;
}

function renderCommuteStatusBanner(commute: CommuteRenderContext): HTMLElement | null {
  switch (commute.state.kind) {
    case 'locked':
      return element('p', 'Unlock vault for travel times', 'commute-status');
    case 'loading':
      return element('p', 'Calculating travel times…', 'commute-status');
    case 'error':
      return element('p', commute.state.message, 'commute-status');
    case 'needs-setup': {
      const status = element('p', 'Enable Routes in ', 'commute-status');
      const settingsBtn = element('button', 'Open Settings', 'quiet');
      settingsBtn.type = 'button';
      settingsBtn.onclick = commute.onOpenSettings;
      status.append(settingsBtn);
      return status;
    }
    case 'ready':
      return null;
  }
}

function renderOriginGroup(
  officeKey: string,
  origin: CommuteOrigin,
  destination: WaypointLike,
  commute: CommuteRenderContext,
): HTMLLIElement {
  const group = element('li', '', 'commute-origin-group');
  group.dataset.originId = origin.id;

  const header = element('div', '', 'commute-origin-header');
  const heading = element('div', origin.label, 'commute-origin-heading');
  heading.title = origin.address;
  header.append(heading, renderOriginModePicker(`${officeKey}|${origin.id}`, origin, commute));
  group.append(header);

  if (commute.state.kind === 'ready') {
    const modeList = element('ul', '', 'commute-mode-list');
    for (const mode of origin.modes) {
      const estimate = commute.state.estimates[commuteEstimateKey(origin, destination, mode)];
      modeList.append(renderModeRow(origin, destination, mode, estimate));
    }
    group.append(modeList);
  }

  return group;
}

function renderModeRow(
  origin: CommuteOrigin,
  destination: WaypointLike,
  mode: CommuteMode,
  estimate: CommuteEstimate | undefined,
): HTMLLIElement {
  const row = element('li', '', 'commute-mode-item');
  row.append(element('span', COMMUTE_MODE_LABELS[mode], 'commute-mode-name'));

  const directionsUrl = buildDirectionsUrl(
    origin.address,
    destination.address,
    mode,
    destination.placeId,
    origin.placeId,
  );
  if (estimate && estimate.status === 'ok') {
    const directions = externalLink(`${formatCommuteSummary(estimate)} ↗`, directionsUrl);
    if (estimate.estimated) {
      directions.title = 'Estimated from fastest Google cycling route plus 6 min / 400 m dock walk overhead';
    } else if (mode === 'train' || mode === 'bus') {
      directions.title = 'Scheduled for next Tuesday at 09:00 local time';
    }
    row.append(directions);
  } else {
    const fallback = element('span', 'No route · ', 'subtle');
    fallback.append(externalLink('Directions ↗', directionsUrl));
    row.append(fallback);
  }
  return row;
}

function renderOriginModePicker(
  pickerKey: string,
  origin: CommuteOrigin,
  commute: CommuteRenderContext,
): HTMLElement {
  const details = document.createElement('details');
  details.className = 'mode-picker';
  details.open = commute.openPickerKey === pickerKey;

  const summary = element('summary', formatSelectedModesLabel(origin.modes));
  summary.setAttribute('aria-label', `Select transport modes for ${origin.label}`);
  details.append(summary);

  const menu = element('div', '', 'mode-menu');
  menu.setAttribute('role', 'group');
  menu.setAttribute('aria-label', `Transport modes for ${origin.label}`);
  const selected = new Set(origin.modes);
  for (const mode of COMMUTE_MODES) {
    const option = document.createElement('label');
    option.className = 'mode-option';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = mode;
    checkbox.checked = selected.has(mode);
    checkbox.disabled = selected.size === 1 && selected.has(mode);
    checkbox.onchange = () => commute.onOriginModeToggle(origin.id, mode, checkbox.checked);
    option.append(checkbox, document.createTextNode(COMMUTE_MODE_LABELS[mode]));
    menu.append(option);
  }
  details.append(menu);
  details.ontoggle = () => commute.onPickerToggle(pickerKey, details.open);
  return details;
}

function externalLink(text: string, href: string): HTMLAnchorElement {
  const anchor = element('a', text);
  anchor.href = href;
  anchor.target = '_blank';
  anchor.rel = 'noopener noreferrer';
  return anchor;
}

function element<T extends keyof HTMLElementTagNameMap>(tag: T, text: string, className = ''): HTMLElementTagNameMap[T] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}
