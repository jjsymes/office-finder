import { COMMUTE_MODE_LABELS, COMMUTE_MODES, type CommuteMode } from '../core/commute.js';

export function elementById<T extends HTMLElement>(id: string): T {
  const found = document.querySelector<T>('#' + id);
  if (!found) throw new Error(`Options page is missing #${id}`);
  return found;
}

export function createModeCheckboxes(
  selectedModes: readonly CommuteMode[],
  onToggle: (mode: CommuteMode, checked: boolean) => void,
): { fragment: DocumentFragment; sync: (activeModes: readonly CommuteMode[]) => void } {
  const fragment = document.createDocumentFragment();
  const checkboxes = new Map<CommuteMode, HTMLInputElement>();

  for (const mode of COMMUTE_MODES) {
    const label = document.createElement('label');
    label.className = 'mode-check';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox';
    checkbox.value = mode;
    checkbox.addEventListener('change', () => onToggle(mode, checkbox.checked));
    label.append(checkbox, document.createTextNode(COMMUTE_MODE_LABELS[mode]));
    fragment.append(label);
    checkboxes.set(mode, checkbox);
  }

  function sync(activeModes: readonly CommuteMode[]): void {
    const active = new Set(activeModes);
    for (const [mode, checkbox] of checkboxes) {
      checkbox.checked = active.has(mode);
      checkbox.disabled = active.size === 1 && active.has(mode);
    }
  }

  sync(selectedModes);
  return { fragment, sync };
}
