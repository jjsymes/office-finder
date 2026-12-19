import type { LinkedInDomSnapshot, PageMetaSnapshot, PageSnapshot } from '../core/listing.js';

export function collectPageSnapshot(topUrl?: string): PageSnapshot {
  type SearchRoot = Document | ShadowRoot;
  type ContainerNode = Element | ShadowRoot;

  const startMs = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
  const timeBudgetMs = 250;
  const timedOut = (): boolean => {
    const now = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();
    return now - startMs > timeBudgetMs;
  };

  const clean = (value: string | null | undefined): string => (value ?? '').replace(/\s+/g, ' ').trim();

  const parseHttpUrl = (raw: string | undefined): URL | null => {
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed : null;
    } catch {
      return null;
    }
  };

  const parsedTopUrl = parseHttpUrl(topUrl);
  const effectiveHref = parsedTopUrl?.href ?? window.location.href;
  const effectiveHostname = parsedTopUrl?.hostname ?? window.location.hostname;
  const effectivePathname = parsedTopUrl?.pathname ?? window.location.pathname;
  const effectiveSearch = parsedTopUrl?.search ?? window.location.search;

  const collectRoots = (doc: Document): SearchRoot[] => {
    const roots: SearchRoot[] = [doc];
    const seen = new Set<SearchRoot>([doc]);
    const maxShadowRoots = 20;
    const maxNodesPerRoot = 6_000;
    let shadowCount = 0;

    for (let i = 0; i < roots.length && shadowCount < maxShadowRoots && !timedOut(); i += 1) {
      const currentRoot = roots[i];
      if (!currentRoot) continue;
      let inspected = 0;
      for (const el of currentRoot.querySelectorAll('*')) {
        inspected += 1;
        if (inspected > maxNodesPerRoot) break;
        const shadow = el.shadowRoot;
        if (!shadow || seen.has(shadow)) continue;
        seen.add(shadow);
        roots.push(shadow);
        shadowCount += 1;
        if (shadowCount >= maxShadowRoots) break;
      }
    }
    return roots;
  };

  const pushUnique = (list: string[], value: string | null | undefined, limit = 30): void => {
    const text = clean(value);
    if (!text || list.length >= limit || list.includes(text)) return;
    list.push(text);
  };

  const readMeta = (selector: string): string | null => {
    const node = document.querySelector<HTMLMetaElement>(selector);
    const value = clean(node?.content);
    return value || null;
  };

  const readJsonLd = (): string[] => {
    const scripts: string[] = [];
    for (const node of document.querySelectorAll('script[type]')) {
      const mime = (node.getAttribute('type') ?? '').toLowerCase().split(';')[0]?.trim();
      if (mime !== 'application/ld+json') continue;
      const content = node.textContent?.trim() ?? '';
      if (!content || content.length > 200_000) continue;
      scripts.push(content);
      if (scripts.length >= 20) break;
    }
    return scripts;
  };

  const readJobIdFromUrl = (rawUrl: string | null | undefined): string | null => {
    if (!rawUrl) return null;
    return /\/jobs\/view\/(?:[^/?#]*-)?(\d+)(?=[/?#]|$)/i.exec(rawUrl)?.[1] ?? null;
  };

  const readJobIdFromComponentKey = (rawKey: string | null | undefined): string | null => {
    if (!rawKey) return null;
    return /job-card-component-ref-(\d+)\b/i.exec(rawKey)?.[1] ?? null;
  };

  const readJobIdFromElement = (element: Element | null): string | null => {
    if (!element) return null;
    const target =
      element.closest('[data-occludable-job-id], [data-job-id], [componentkey*="job-card-component-ref-"]') ??
      element.querySelector('[data-occludable-job-id], [data-job-id], [componentkey*="job-card-component-ref-"]');
    if (!target) return null;
    const raw =
      target.getAttribute('data-occludable-job-id') ??
      target.getAttribute('data-job-id') ??
      readJobIdFromComponentKey(target.getAttribute('componentkey'));
    const id = clean(raw);
    return /^\d+$/.test(id) ? id : null;
  };

  const readUrlJobId = (): string | null => {
    const queryParams = new URLSearchParams(effectiveSearch);
    const fromQuery = clean(queryParams.get('currentJobId') ?? queryParams.get('selectedJobId'));
    if (/^\d+$/.test(fromQuery)) return fromQuery;
    const fromPath = readJobIdFromUrl(effectivePathname);
    if (fromPath) return fromPath;
    const windowParams = new URLSearchParams(window.location.search);
    const fromWindowQuery = clean(windowParams.get('currentJobId') ?? windowParams.get('selectedJobId'));
    if (/^\d+$/.test(fromWindowQuery)) return fromWindowQuery;
    return readJobIdFromUrl(window.location.href);
  };

  const actionAnchorPattern = /^(?:(?:easy\s+)?apply(?:\s*↗)?|saved?)$/i;
  const workplaceAnchorPattern = /^(?:remote|hybrid|on-?site)$/i;
  const resultsCountCue = /^\d[\d,]*\+?\s+results?\b/i;
  const jobListHeadingCue = /^jobs\s+that\s+match\s+your\s+profile$/i;
  const ignoredHeadingPattern =
    /^(?:jobs\s+that\s+match|top\s+job\s+picks|recommended\s+for\s+you|similar\s+jobs|more\s+jobs|determine\s+your\s+fit|your\s+profile)/i;
  const genericImageAlt =
    /^(?:company|organization|employer|school|linkedin|profile|avatar|photo|verified|icon|image|banner|cover)$/i;
  const companyLogoSrc = /company[-_]logo/i;
  const companyLabelPrefix = /^(?:company(?:\s+logo\s+for)?|organization|employer)\s*[:,]\s*/i;
  const excludedSectionHeading = /^(?:similar jobs|people also viewed|more jobs|about the job)/i;
  const excludedContainerSelector =
    '.jobs-search-results-list, .jobs-similar-jobs, .similar-jobs, [data-view-name*="similar"], [aria-label*="Similar jobs" i], [aria-label*="People also viewed" i]';
  const descriptionSelector = '#job-details, .jobs-description, .description__text';

  const stripCompanyDecorations = (raw: string | null | undefined): string =>
    clean(raw)
      .replace(companyLabelPrefix, '')
      .replace(/\s+logo$/i, '')
      .replace(/\.+$/, '')
      .trim();

  const isApplyOrSaveControl = (node: Element): boolean => {
    const text = clean(node.textContent);
    if (text.length <= 24 && actionAnchorPattern.test(text)) return true;
    if (node.tagName !== 'BUTTON') return false;
    const ariaLabel = clean(node.getAttribute('aria-label'));
    return (
      ariaLabel.length <= 60 &&
      /\b(?:apply|unsave|save\s+the\s+job|saved\s+job)\b/i.test(ariaLabel) &&
      !/\bfilter/i.test(ariaLabel)
    );
  };

  const sectionHasApplyCache = new WeakMap<Element, boolean>();
  const sectionHasExcludedHeadingCache = new WeakMap<Element, boolean>();

  const sectionHasDirectApplyOrSave = (section: Element): boolean => {
    const cached = sectionHasApplyCache.get(section);
    if (cached !== undefined) return cached;
    let found = false;
    for (const control of section.querySelectorAll('button, a')) {
      if (isApplyOrSaveControl(control)) {
        found = true;
        break;
      }
    }
    sectionHasApplyCache.set(section, found);
    return found;
  };

  const sectionHasExcludedHeading = (section: Element): boolean => {
    const cached = sectionHasExcludedHeadingCache.get(section);
    if (cached !== undefined) return cached;
    let found = false;
    for (const headingNode of section.querySelectorAll('h2, h3')) {
      if (headingNode.closest('section') !== section) continue;
      if (excludedSectionHeading.test(clean(headingNode.textContent))) {
        found = true;
        break;
      }
    }
    sectionHasExcludedHeadingCache.set(section, found);
    return found;
  };

  const isNodeSelfExcluded = (el: Element, skipDescription: boolean): boolean => {
    const tag = el.tagName;
    if (tag === 'ASIDE' || tag === 'HEADER' || tag === 'NAV' || tag === 'FOOTER') return true;
    if (el.matches(excludedContainerSelector)) return true;
    if (skipDescription && el.matches(descriptionSelector)) return true;
    if (tag === 'SECTION' && !sectionHasDirectApplyOrSave(el) && sectionHasExcludedHeading(el)) return true;
    return false;
  };

  const isExcluded = (node: Element, root: ContainerNode, skipDescription: boolean): boolean => {
    let current: Element | null = node;
    while (current && current !== root) {
      if (isNodeSelfExcluded(current, skipDescription)) return true;
      current = current.parentElement;
    }
    return false;
  };

  const isCompanyLogoImg = (img: Element): boolean => {
    const rawAlt = clean(img.getAttribute('alt'));
    if (!rawAlt) return false;
    if (/^company\s+logo\s+for\b/i.test(rawAlt)) return true;
    if (/\s+logo$/i.test(rawAlt)) return !/^linkedin\s+logo$/i.test(rawAlt);
    const src = clean(img.getAttribute('src'));
    return companyLogoSrc.test(src) && !genericImageAlt.test(rawAlt);
  };

  const companySignalCache = new WeakMap<ContainerNode, boolean>();
  const hasCompanySignal = (container: ContainerNode): boolean => {
    const cached = companySignalCache.get(container);
    if (cached !== undefined) return cached;

    let found = false;
    for (const anchor of container.querySelectorAll('a[href*="/company/"], a[href*="/school/"]')) {
      if (!isExcluded(anchor, container, true)) {
        found = true;
        break;
      }
    }
    if (!found) {
      for (const img of container.querySelectorAll('img[alt]')) {
        if (!isExcluded(img, container, true) && isCompanyLogoImg(img)) {
          found = true;
          break;
        }
      }
    }
    companySignalCache.set(container, found);
    return found;
  };

  interface RootIndex {
    readonly jobListContainers: Set<Element>;
    readonly containsJobListAncestors: Set<Element>;
    readonly hasAnyJobList: boolean;
  }

  const markAncestors = (start: Element | null, root: ContainerNode, target: Set<Element>): void => {
    let cur = start;
    while (cur && cur !== root) {
      if (target.has(cur)) break;
      target.add(cur);
      cur = cur.parentElement;
    }
  };

  const lowestCommonAncestor = (a: Element, b: Element, root: ContainerNode): Element | null => {
    const ancestorsA = new Set<Element>();
    let cur: Element | null = a;
    while (cur && cur !== root) {
      ancestorsA.add(cur);
      cur = cur.parentElement;
    }
    cur = b;
    while (cur && cur !== root) {
      if (ancestorsA.has(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  };

  const buildRootIndex = (root: ContainerNode): RootIndex => {
    const jobListContainers = new Set<Element>();
    const containsJobListAncestors = new Set<Element>();

    const registerListContainer = (el: Element | null): void => {
      if (!el || el === root) return;
      jobListContainers.add(el);
      markAncestors(el, root, containsJobListAncestors);
    };

    for (const el of root.querySelectorAll('.jobs-search-results-list, [data-view-name*="job-search-results"]')) {
      if (!isExcluded(el, root, false)) registerListContainer(el);
    }

    for (const list of root.querySelectorAll('ul, ol')) {
      if (isExcluded(list, root, false)) continue;
      if (list.querySelector('li[data-occludable-job-id], li[data-job-id], li a[href*="/jobs/view/"]')) {
        registerListContainer(list);
      }
    }

    // Group 2026 SDUI job cards (componentkey="job-card-component-ref-<id>") and classic job cards by ID in one O(N) pass.
    const distinctCardEls: Element[] = [];
    const seenCardIds = new Set<string>();
    for (const el of root.querySelectorAll(
      '[componentkey^="job-card-component-ref-"], [data-occludable-job-id], [data-job-id]',
    )) {
      if (isExcluded(el, root, false)) continue;
      const id =
        readJobIdFromComponentKey(el.getAttribute('componentkey')) ??
        clean(el.getAttribute('data-occludable-job-id') ?? el.getAttribute('data-job-id'));
      if (!/^\d+$/.test(id) || seenCardIds.has(id)) continue;
      seenCardIds.add(id);
      distinctCardEls.push(el);
      if (distinctCardEls.length >= 2) break;
    }
    if (distinctCardEls.length >= 2 && distinctCardEls[0] && distinctCardEls[1]) {
      registerListContainer(lowestCommonAncestor(distinctCardEls[0], distinctCardEls[1], root));
    }

    // Distinct /jobs/view/<id> links in a div-based list (2026 non-ul list fallback).
    const distinctLinkEls: Element[] = [];
    const seenLinkIds = new Set<string>();
    for (const anchor of root.querySelectorAll('a[href*="/jobs/view/"]')) {
      if (isExcluded(anchor, root, false)) continue;
      const id = readJobIdFromUrl(anchor.getAttribute('href'));
      if (!id || seenLinkIds.has(id)) continue;
      seenLinkIds.add(id);
      distinctLinkEls.push(anchor);
      if (distinctLinkEls.length >= 2) break;
    }
    if (distinctLinkEls.length >= 2 && distinctLinkEls[0] && distinctLinkEls[1]) {
      registerListContainer(lowestCommonAncestor(distinctLinkEls[0], distinctLinkEls[1], root));
    }

    // Dismiss buttons in SDUI left rail as another O(N) signal if card IDs ever change.
    const dismissButtons: Element[] = [];
    for (const btn of root.querySelectorAll('button[aria-label^="Dismiss "]')) {
      if (isExcluded(btn, root, false)) continue;
      dismissButtons.push(btn);
      if (dismissButtons.length >= 2) break;
    }
    if (dismissButtons.length >= 2 && dismissButtons[0] && dismissButtons[1]) {
      registerListContainer(lowestCommonAncestor(dismissButtons[0], dismissButtons[1], root));
    }

    // Single-pass scan for "99+ results" / "Jobs that match your profile" cues (never nested!).
    let cueScanCount = 0;
    for (const node of root.querySelectorAll('p, span, h2, h3')) {
      cueScanCount += 1;
      if (cueScanCount > 1_200 || timedOut()) break;
      if (node.childElementCount > 2) continue;
      const text = clean(node.textContent);
      if (text.length < 7 || text.length > 90) continue;
      if (!resultsCountCue.test(text) && !jobListHeadingCue.test(text)) continue;
      if (isExcluded(node, root, false)) continue;
      markAncestors(node, root, containsJobListAncestors);
      // Mark the tightest non-excluded rail ancestor that has no Apply/Save control as a job-list container.
      let rail: Element | null = node.parentElement;
      let steps = 0;
      while (rail && rail !== root && steps < 4) {
        if (sectionHasDirectApplyOrSave(rail)) break;
        jobListContainers.add(rail);
        rail = rail.parentElement;
        steps += 1;
      }
    }

    return {
      jobListContainers,
      containsJobListAncestors,
      hasAnyJobList: jobListContainers.size > 0 || containsJobListAncestors.size > 0,
    };
  };

  const isInJobList = (node: Element, root: ContainerNode, index: RootIndex): boolean => {
    if (
      node.closest(
        '.jobs-search-results-list, [data-view-name*="job-search-results"], [data-occludable-job-id], [data-job-id], [componentkey^="job-card-component-ref-"]',
      )
    ) {
      return true;
    }
    const item = node.closest('li');
    if (
      item &&
      (item.hasAttribute('data-occludable-job-id') ||
        item.hasAttribute('data-job-id') ||
        item.querySelector('a[href*="/jobs/view/"]') ||
        item.closest('ul, ol')?.querySelector('li[data-occludable-job-id], li[data-job-id], a[href*="/jobs/view/"]'))
    ) {
      return true;
    }
    let current: Element | null = node;
    while (current && current !== root) {
      if (index.jobListContainers.has(current)) return true;
      current = current.parentElement;
    }
    return false;
  };

  const findDetailsContainerFromAnchor = (
    anchor: Element,
    root: ContainerNode,
    index: RootIndex,
    preferSmallest: boolean,
    requireApplyIfAvailable = false,
  ): ContainerNode | null => {
    let best: ContainerNode | null = null;
    let current: Element | null = anchor.parentElement;
    while (current && current !== root) {
      if (index.containsJobListAncestors.has(current)) break;
      if (hasCompanySignal(current)) {
        if (!requireApplyIfAvailable || sectionHasDirectApplyOrSave(current)) {
          if (preferSmallest) return current;
          best = current;
        } else if (!best) {
          best = current;
        }
      }
      current = current.parentElement;
    }
    if (!best && !index.hasAnyJobList && hasCompanySignal(root)) return root;
    return best;
  };

  const findActiveCard = (jobId: string | null, roots: readonly SearchRoot[]): Element | null => {
    if (jobId && /^\d+$/.test(jobId)) {
      for (const root of roots) {
        const byId = root.querySelector(
          `[componentkey="job-card-component-ref-${jobId}"], [data-occludable-job-id="${jobId}"], [data-job-id="${jobId}"]`,
        );
        if (byId) return byId;
      }
    }
    for (const root of roots) {
      const active = root.querySelector(
        '.jobs-search-results-list__list-item--active, .jobs-search-two-pane__job-card-container--active',
      );
      if (active) return active;
    }
    for (const root of roots) {
      for (const current of root.querySelectorAll('[aria-current="page"]')) {
        const item = current.closest('li');
        if (!item) continue;
        if (
          item.closest('.jobs-search-results-list') ||
          item.hasAttribute('data-occludable-job-id') ||
          item.hasAttribute('data-job-id') ||
          item.querySelector('a[href*="/jobs/view/"]')
        ) {
          return item;
        }
      }
    }
    return null;
  };

  const readLinkedInJobId = (details: ContainerNode | null, roots: readonly SearchRoot[]): string | null => {
    const fromUrl = readUrlJobId();
    if (fromUrl) return fromUrl;
    if (details) {
      for (const selector of ['.topcard__link[href*="/jobs/view/"]', 'a[href*="/jobs/view/"]']) {
        for (const anchor of details.querySelectorAll(selector)) {
          if (isExcluded(anchor, details, true)) continue;
          const fromAnchor = readJobIdFromUrl(anchor.getAttribute('href'));
          if (fromAnchor) return fromAnchor;
        }
      }
    }
    return readJobIdFromElement(findActiveCard(null, roots));
  };

  const findDetailsPane = (roots: readonly SearchRoot[], urlJobId: string | null): ContainerNode | null => {
    const selectors = [
      '.jobs-details',
      '.jobs-search__job-details',
      '.jobs-details__main-content',
      '.scaffold-layout__detail',
      '.job-view-layout',
      '.two-pane-serp-page__detail-view',
      '.details-pane__content',
      '.top-card-layout',
      '[data-view-name="job-detail-page"]',
      '[data-view-name*="job-detail"]',
      '[data-testid*="job-detail"]',
      '[aria-label*="Job details" i]',
    ];
    for (const selector of selectors) {
      for (const root of roots) {
        const node = root.querySelector(selector);
        if (node && clean(node.textContent)) return node;
      }
    }

    const isJobView = /^\/jobs\/view\//i.test(effectivePathname);
    const isJobContext =
      /^\/jobs(?:\/|$)/i.test(effectivePathname) ||
      /^\/(?:company|school)\/[^/]+\/jobs(?:\/|$)/i.test(effectivePathname) ||
      Boolean(urlJobId);
    if (!isJobContext) return null;

    const candidateRoots: ContainerNode[] = [];
    for (const searchRoot of roots) {
      const candidate: ContainerNode | null =
        'body' in searchRoot
          ? (searchRoot.querySelector('main, [role="main"]') ?? searchRoot.body)
          : (searchRoot.querySelector('main, [role="main"]') ?? searchRoot);
      if (candidate && clean(candidate.textContent)) candidateRoots.push(candidate);
    }

    const indexedRoots = candidateRoots.map((root) => ({ root, index: buildRootIndex(root) }));

    // Fast path 1: direct /jobs/view/<currentJobId> title link in right-hand details header (2026 SDUI).
    if (urlJobId && /^\d+$/.test(urlJobId)) {
      for (const { root, index } of indexedRoots) {
        for (const anchor of root.querySelectorAll(`a[href*="/jobs/view/${urlJobId}"]`)) {
          if (isInJobList(anchor, root, index) || isExcluded(anchor, root, true)) continue;
          const container = findDetailsContainerFromAnchor(anchor, root, index, true, true);
          if (container) return container;
        }
      }
    }

    // Fast path 2: Apply / Save button anchor (cheap predicate checked FIRST before DOM walks!).
    for (const { root, index } of indexedRoots) {
      for (const control of root.querySelectorAll('button, a')) {
        if (timedOut()) break;
        if (!isApplyOrSaveControl(control)) continue;
        if (isInJobList(control, root, index) || isExcluded(control, root, true)) continue;
        const container = findDetailsContainerFromAnchor(control, root, index, true);
        if (container) return container;
      }
    }

    // Fallback 3: Workplace type pill anchor (cheap text check FIRST!).
    for (const { root, index } of indexedRoots) {
      for (const pill of root.querySelectorAll('span, li, button, a')) {
        if (timedOut()) break;
        if (pill.childElementCount > 1) continue;
        const text = clean(pill.textContent);
        if (text.length < 6 || text.length > 8 || !workplaceAnchorPattern.test(text)) continue;
        if (isInJobList(pill, root, index) || isExcluded(pill, root, true)) continue;
        const container = findDetailsContainerFromAnchor(pill, root, index, true);
        if (container) return container;
      }
    }

    // Fallback 4: Heading anchor (h1, h2).
    for (const { root, index } of indexedRoots) {
      for (const tag of ['h1', 'h2']) {
        for (const heading of root.querySelectorAll(tag)) {
          if (timedOut()) break;
          const text = clean(heading.textContent);
          if (!text || ignoredHeadingPattern.test(text)) continue;
          if (isInJobList(heading, root, index) || isExcluded(heading, root, true)) continue;
          const container = findDetailsContainerFromAnchor(heading, root, index, false);
          if (container) return container;
        }
      }
    }

    if (isJobView) {
      return (
        candidateRoots.find((root) => hasCompanySignal(root)) ??
        candidateRoots.find((root) => 'querySelectorAll' in root && [...root.querySelectorAll('button, a')].some(isApplyOrSaveControl)) ??
        candidateRoots[0] ??
        null
      );
    }

    return null;
  };

  const collectLinkedIn = (): LinkedInDomSnapshot | null => {
    if (!/(?:^|\.)linkedin\.com$/i.test(effectiveHostname)) return null;

    const roots = collectRoots(document);
    const urlJobId = readUrlJobId();
    const details = findDetailsPane(roots, urlJobId);
    const jobId = readLinkedInJobId(details, roots);
    const companies: string[] = [];
    const locations: string[] = [];
    const workplaceTypes: string[] = [];

    if (details) {
      const companySelectors = [
        '.job-details-jobs-unified-top-card__company-name a',
        '.job-details-jobs-unified-top-card__company-name',
        '.jobs-unified-top-card__company-name a',
        '.jobs-unified-top-card__company-name',
        '.topcard__org-name-link',
      ];
      for (const selector of companySelectors) {
        for (const node of details.querySelectorAll(selector)) {
          if (!isExcluded(node, details, false)) pushUnique(companies, node.textContent);
        }
      }

      const anchors = details.querySelectorAll('a[href*="/company/"], a[href*="/school/"]');
      let inspectedAnchors = 0;
      for (const anchor of anchors) {
        if (inspectedAnchors >= 8) break;
        if (isExcluded(anchor, details, true)) continue;
        inspectedAnchors += 1;
        const text = clean(anchor.textContent);
        if (text) {
          pushUnique(companies, text);
        } else {
          const fromAria = stripCompanyDecorations(anchor.getAttribute('aria-label'));
          if (fromAria && !genericImageAlt.test(fromAria)) {
            pushUnique(companies, fromAria);
          } else {
            const alt = stripCompanyDecorations(anchor.querySelector('img[alt]')?.getAttribute('alt'));
            if (alt && !genericImageAlt.test(alt)) pushUnique(companies, alt);
          }
        }
      }

      if (companies.length === 0) {
        const pushCompanyFromLogo = (img: Element): void => {
          const fromAlt = stripCompanyDecorations(img.getAttribute('alt'));
          if (fromAlt && !genericImageAlt.test(fromAlt)) {
            pushUnique(companies, fromAlt);
          }
          let nextSib = img.nextElementSibling;
          if (!nextSib && img.parentElement && img.parentElement !== details && !clean(img.parentElement.textContent)) {
            nextSib = img.parentElement.nextElementSibling;
          }
          if (nextSib && !isExcluded(nextSib, details, true) && !nextSib.matches('h1, h2, h3, button')) {
            const sibText = clean(nextSib.textContent);
            if (sibText.length >= 1 && sibText.length <= 80 && !/[·•]/.test(sibText)) {
              pushUnique(companies, sibText);
            }
          }
        };

        const logoImgs: Element[] = [];
        const fallbackImgs: Element[] = [];
        for (const img of details.querySelectorAll('img[alt]')) {
          if (isExcluded(img, details, true)) continue;
          const rawAlt = clean(img.getAttribute('alt'));
          if (!rawAlt) continue;
          if (isCompanyLogoImg(img)) {
            logoImgs.push(img);
          } else if (
            rawAlt.length <= 80 &&
            !/[·•]/.test(rawAlt) &&
            !genericImageAlt.test(rawAlt) &&
            !/\b(?:profile|avatar|photo|headshot)\b/i.test(rawAlt)
          ) {
            fallbackImgs.push(img);
          }
        }
        for (const img of [...logoImgs, ...fallbackImgs].slice(0, 8)) {
          pushCompanyFromLogo(img);
          if (companies.length > 0) break;
        }
      }

      const isSeparatorOnly = (text: string): boolean => !text || /^[·•|,-]+$/.test(text);

      const directLocationSelectors = [
        '.job-details-jobs-unified-top-card__bullet',
        '.jobs-unified-top-card__bullet',
        '.topcard__flavor--bullet',
      ];
      for (const selector of directLocationSelectors) {
        for (const node of details.querySelectorAll(selector)) {
          if (!isExcluded(node, details, false)) pushUnique(locations, node.textContent);
        }
      }

      const locationContainerSelectors = [
        '.job-details-jobs-unified-top-card__primary-description-container',
        '.job-details-jobs-unified-top-card__tertiary-description-container',
        '.jobs-unified-top-card__primary-description',
        '.topcard__flavor-row',
      ];
      for (const selector of locationContainerSelectors) {
        for (const container of details.querySelectorAll(selector)) {
          if (isExcluded(container, details, false)) continue;
          for (const leaf of container.querySelectorAll('.tvm__text, span')) {
            if (isExcluded(leaf, details, false) || leaf.querySelector('a, .tvm__text, span')) continue;
            const leafText = clean(leaf.textContent);
            if (!isSeparatorOnly(leafText)) pushUnique(locations, leafText);
          }
          pushUnique(locations, container.textContent);
        }
      }

      for (const node of details.querySelectorAll('.topcard__flavor')) {
        if (!isExcluded(node, details, false) && !node.querySelector('a')) {
          pushUnique(locations, node.textContent);
        }
      }

      const hasBulletSeparator = (text: string): boolean => /[·•]/.test(text);
      const isCompanyInsightBlock = (node: Element, text: string): boolean =>
        Boolean(node.closest('.job-details-jobs-unified-top-card__job-insight, .jobs-unified-top-card__job-insight')) ||
        /\b\d[\d,–-]*\+?\s+(?:employees?|followers?)\b/i.test(text);
      const isResultsNoiseBlock = (text: string): boolean =>
        /\b\d[\d,]*\+?\s+results?\b/i.test(text) || /\bhow\s+promoted\s+jobs\s+are\s+ranked\b/i.test(text);

      const metadataCue =
        /\b(?:ago|reposted|applicants?|clicked\s+apply|promoted(?:\s+by)?|responses\s+managed|reviewing\s+applicants|actively\s+recruiting|be\s+among\s+the\s+first|no\s+longer\s+accepting\s+applications|application\s+submitted|applied\s+on|full-?time|part-?time|contract|internship)\b/i;
      const barePillPattern =
        /^(?:remote|hybrid|on-?site|full-?time|part-?time|contract|temporary|internship|volunteer)$/i;
      const isShortLeafLocationNode = (node: Element): boolean =>
        (node.tagName === 'SPAN' || node.tagName === 'P' || node.tagName === 'DIV') &&
        !node.querySelector('span, p, div, a, button, h1, h2, h3') &&
        !node.closest('h1, h2, h3, a, button') &&
        !isExcluded(node, details, true);
      const findPrecedingElement = (start: Element, skipPills: boolean): Element | null => {
        let sib = start.previousElementSibling;
        while (sib) {
          const text = clean(sib.textContent);
          if (isSeparatorOnly(text) || (skipPills && barePillPattern.test(text))) {
            sib = sib.previousElementSibling;
            continue;
          }
          return sib;
        }
        return null;
      };
      const findPrecedingBlock = (start: Element, skipPills: boolean): Element | null => {
        let current: Element | null = start;
        let depth = 0;
        while (current && current !== details && depth < 4) {
          const preceding = findPrecedingElement(current, skipPills);
          if (preceding) return preceding;
          current = current.parentElement;
          depth += 1;
        }
        return null;
      };
      const collectLocationFromPreceding = (anchor: Element, skipPills: boolean): boolean => {
        const preceding = findPrecedingBlock(anchor, skipPills);
        if (!preceding || isExcluded(preceding, details, true)) return false;

        const candidateNode = isShortLeafLocationNode(preceding)
          ? preceding
          : ([...preceding.querySelectorAll('span, p, div')].filter(isShortLeafLocationNode).pop() ?? null);
        if (!candidateNode) return false;

        const candidateText = clean(candidateNode.textContent);
        if (
          candidateText.length >= 2 &&
          candidateText.length <= 120 &&
          !metadataCue.test(candidateText) &&
          !workplaceAnchorPattern.test(candidateText) &&
          !isResultsNoiseBlock(candidateText)
        ) {
          pushUnique(locations, candidateText);
          return true;
        }
        return false;
      };
      const matchesMetadataText = (node: Element): boolean => {
        const text = clean(node.textContent);
        if (text.length < 3 || text.length > 140 || !metadataCue.test(text)) return false;
        if (!hasBulletSeparator(text)) return true;
        const segments = text.split(/[·•]/).map(clean).filter(Boolean);
        return (
          segments.length > 0 &&
          segments.every((seg) => metadataCue.test(seg) || barePillPattern.test(seg) || isResultsNoiseBlock(seg))
        );
      };

      let adjacentCount = 0;
      let scannedMeta = 0;
      for (const node of details.querySelectorAll('span, p, div')) {
        scannedMeta += 1;
        if (adjacentCount >= 6 || scannedMeta > 600 || timedOut()) break;
        if (!matchesMetadataText(node)) continue;
        if (node.closest('h1, h2, h3, a, button') || isExcluded(node, details, true)) continue;
        const text = clean(node.textContent);
        if (isCompanyInsightBlock(node, text)) continue;
        const hasTighterMetadataChild = [...node.querySelectorAll('span, p, div')].some(matchesMetadataText);
        if (hasTighterMetadataChild) continue;

        if (collectLocationFromPreceding(node, false)) {
          adjacentCount += 1;
        }
      }

      let workplaceAdjacentCount = 0;
      let scannedWorkplace = 0;
      for (const node of details.querySelectorAll('span, li, button, a')) {
        scannedWorkplace += 1;
        if (workplaceAdjacentCount >= 4 || scannedWorkplace > 400 || timedOut()) break;
        if (node.childElementCount > 1) continue;
        const text = clean(node.textContent);
        if (!workplaceAnchorPattern.test(text) || isCompanyInsightBlock(node, text)) continue;
        if (node.closest('h1, h2, h3') || isExcluded(node, details, true)) continue;

        if (collectLocationFromPreceding(node, true)) {
          workplaceAdjacentCount += 1;
        }
      }

      let middotCount = 0;
      let scannedMiddot = 0;
      for (const node of details.querySelectorAll('p, div, span')) {
        scannedMiddot += 1;
        if (middotCount >= 10 || scannedMiddot > 600 || timedOut()) break;
        const text = clean(node.textContent);
        if (!hasBulletSeparator(text) || text.length < 4 || text.length > 180) continue;
        if (isCompanyInsightBlock(node, text) || isResultsNoiseBlock(text) || isExcluded(node, details, true)) continue;
        const hasCompactChild = [...node.querySelectorAll('p, div, span')].some((child) => {
          const childText = clean(child.textContent);
          return hasBulletSeparator(childText) && childText.length >= 4 && childText.length <= 180;
        });
        if (hasCompactChild) continue;
        pushUnique(locations, text);
        middotCount += 1;
      }

      // Clean fallback: short standalone leaf <p>/<span> inside the job header (e.g. when no Promoted/ago cue exists).
      if (locations.length === 0) {
        let leafCount = 0;
        for (const node of details.querySelectorAll('p, span')) {
          leafCount += 1;
          if (locations.length >= 8 || leafCount > 200 || timedOut()) break;
          if (!isShortLeafLocationNode(node)) continue;
          const text = clean(node.textContent);
          if (
            text.length >= 2 &&
            text.length <= 100 &&
            !metadataCue.test(text) &&
            !barePillPattern.test(text) &&
            !isResultsNoiseBlock(text) &&
            !isCompanyInsightBlock(node, text)
          ) {
            pushUnique(locations, text);
          }
        }
      }

      const workplaceSelectors = [
        '.job-details-jobs-unified-top-card__workplace-type',
        '.jobs-unified-top-card__workplace-type',
      ];
      for (const selector of workplaceSelectors) {
        for (const node of details.querySelectorAll(selector)) {
          if (!isExcluded(node, details, false)) pushUnique(workplaceTypes, node.textContent);
        }
      }

      let scannedWpTypes = 0;
      for (const node of details.querySelectorAll('span, li, button, a')) {
        scannedWpTypes += 1;
        if (workplaceTypes.length >= 10 || scannedWpTypes > 400 || timedOut()) break;
        if (node.childElementCount > 1) continue;
        const text = clean(node.textContent);
        if (!workplaceAnchorPattern.test(text)) continue;
        if (isExcluded(node, details, true)) continue;
        pushUnique(workplaceTypes, text);
      }
    }

    // Active left-rail card fallback (classic LinkedIn + 2026 SDUI job-card-component-ref-<jobId>).
    const card = findActiveCard(jobId, roots);
    if (card) {
      for (const selector of [
        '.artdeco-entity-lockup__subtitle',
        '.job-card-container__primary-description',
        '.job-card-container__company-name',
        '.base-search-card__subtitle',
      ]) {
        for (const node of card.querySelectorAll(selector)) pushUnique(companies, node.textContent);
      }
      for (const selector of [
        '.artdeco-entity-lockup__caption',
        '.job-card-container__metadata-wrapper',
        '.job-card-container__metadata-item',
        '.job-search-card__location',
      ]) {
        for (const node of card.querySelectorAll(selector)) pushUnique(locations, node.textContent);
      }

      // 2026 SDUI active card fallback: <p> rows inside job-card-component-ref-<jobId> are [Title, Company, Location (Workplace), ...].
      const cardParagraphs: string[] = [];
      for (const p of card.querySelectorAll('p')) {
        if (p.closest('button')) continue;
        const text = clean(p.textContent);
        if (!text || text.length > 140) continue;
        if (!cardParagraphs.includes(text)) cardParagraphs.push(text);
        if (cardParagraphs.length >= 6) break;
      }
      if (cardParagraphs.length >= 2) {
        if (companies.length === 0) pushUnique(companies, cardParagraphs[1]);
        if (cardParagraphs.length >= 3) pushUnique(locations, cardParagraphs[2]);
      }

      for (const node of card.querySelectorAll('.job-card-container__metadata-item, span, li, p')) {
        const text = clean(node.textContent);
        if (workplaceAnchorPattern.test(text)) pushUnique(workplaceTypes, text);
      }
    }

    return { jobId, companies, locations, workplaceTypes };
  };

  const meta: PageMetaSnapshot = {
    siteName: readMeta('meta[property="og:site_name"]'),
    ogTitle: readMeta('meta[property="og:title"]'),
    description: readMeta('meta[property="og:description"]') ?? readMeta('meta[name="description"]'),
  };

  return {
    url: effectiveHref,
    title: clean(document.title),
    jsonLd: readJsonLd(),
    linkedin: collectLinkedIn(),
    meta,
  };
}
