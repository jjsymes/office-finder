import { readSourceUrl } from './citation.js';
import { isRecord } from '../sources/json.js';
import type { Citation, GoogleResult } from '../sources/research/types.js';

export type { Citation, GoogleResult };

function fail(): never {
  throw new Error('Gemini did not return a usable answer with sources and search suggestions.');
}

function readCitation(value: unknown): Citation {
  if (!isRecord(value) || typeof value.title !== 'string' || !value.title.trim()) return fail();
  return { title: value.title, url: readSourceUrl(value.url) };
}

export function readGoogleResult(value: unknown): GoogleResult {
  if (!isRecord(value) || typeof value.text !== 'string' || !value.text.trim() ||
      !Array.isArray(value.citations) || !value.citations.length ||
      typeof value.suggestions !== 'string' || !value.suggestions.trim() || value.suggestions.length > 100_000) return fail();
  return { text: value.text, citations: value.citations.map(readCitation), suggestions: value.suggestions };
}

const allowedAttributes = new Map([
  ['style', []],
  ['div', ['class']],
  ['span', ['class']],
  ['a', ['class', 'target', 'href', 'rel', 'aria-label']],
  ['svg', ['class', 'width', 'height', 'viewBox', 'fill', 'xmlns', 'aria-hidden']],
  ['path', ['d', 'fill', 'fill-rule', 'clip-rule']],
]);

// Google supplies the search chips as HTML and CSS. Validate the entire inert fragment before mounting it.
function searchSuggestions(markup: string): HTMLElement {
  const template = document.createElement('template');
  template.innerHTML = markup;
  const fragment = template.content;
  if (!fragment.querySelector('a[href]')) return fail();
  for (const node of fragment.querySelectorAll('*')) {
    const allowed = allowedAttributes.get(node.localName);
    if (!allowed || node.getAttributeNames().some(name => !allowed.includes(name))) return fail();
    if (node.localName === 'style' && /\\|\/\*|url\s*\(|image-set|:host|@(?!media\b)/i.test(node.textContent ?? '')) return fail();
    if (node.hasAttribute('fill') && !/^(?:none|currentColor|#[a-f0-9]{3,8})$/i.test(node.getAttribute('fill') ?? '')) return fail();
    if (node.localName === 'a') {
      const url = new URL(node.getAttribute('href') ?? '');
      if (url.protocol !== 'https:' || url.username || url.password || url.port ||
          !['www.google.com', 'google.com', 'vertexaisearch.cloud.google.com'].includes(url.hostname)) return fail();
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  }
  const host = document.createElement('div');
  host.style.contain = 'content';
  host.attachShadow({ mode: 'closed' }).append(fragment);
  return host;
}

export function renderGoogleResult(result: GoogleResult): HTMLElement {
  const panel = document.createElement('section');
  const answer = document.createElement('p');
  answer.style.whiteSpace = 'pre-wrap';
  answer.textContent = result.text;
  const sources = document.createElement('p');
  sources.style.margin = '8px 0';
  for (const citation of result.citations) {
    if (sources.childNodes.length) sources.append(' · ');
    const link = document.createElement('a');
    link.textContent = citation.title;
    link.href = citation.url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    sources.append(link);
  }
  panel.append(answer, sources, searchSuggestions(result.suggestions));
  return panel;
}
