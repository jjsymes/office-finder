import { isRecord, type JsonRecord } from '../json.js';
import { instructions, publicSource } from './evidence.js';
import { postJson } from './request.js';
import type { Evidence, ProviderRequestOptions } from './types.js';

const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

function collectVerifiedSources(searches: JsonRecord[]): Set<string> {
  const sources = new Set<string>();
  for (const block of searches) {
    if (!Array.isArray(block.content)) continue;
    for (const result of block.content) {
      if (!isRecord(result) || result.type !== 'web_search_result') continue;
      const url = publicSource(result.url);
      if (url) sources.add(url);
    }
  }
  return sources;
}

function firstCitedSource(block: JsonRecord, sources: Set<string>): string | null {
  if (!Array.isArray(block.citations)) return null;
  for (const note of block.citations) {
    if (!isRecord(note) || note.type !== 'web_search_result_location') continue;
    const url = publicSource(note.url);
    if (url && sources.has(url)) return url;
  }
  return null;
}

// A citation can cover just part of a line. Keep it attached to the same office when joining text blocks.
function readOffices(blocks: JsonRecord[], sources: Set<string>): Evidence[] {
  const offices = new Map<string, Evidence>();
  let line = '';
  let sourceUrl: string | undefined;

  function endLine(): void {
    const fields = line.split('|').map((field) => field.trim());
    if (fields.length === 3 && fields.every(Boolean) && sourceUrl) {
      const [name, address, evidence] = fields;
      if (name && address && evidence) {
        offices.set(address.toLowerCase(), { name, address, evidence, sourceUrl });
      }
    }
    line = '';
    sourceUrl = undefined;
  }

  for (const block of blocks) {
    if (block.type !== 'text' || typeof block.text !== 'string') continue;
    const cited = firstCitedSource(block, sources);
    for (const fragment of block.text.split(/(?<=\n)/)) {
      line += fragment;
      if (fragment.trim() && cited) sourceUrl ??= cited;
      if (fragment.endsWith('\n')) endLine();
      if (offices.size === 5) return [...offices.values()];
    }
  }

  const allText = blocks
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text as string)
    .join('')
    .trim();
  endLine();
  if (!offices.size && allText !== 'NONE') throw new Error('Missing Anthropic search evidence.');
  return [...offices.values()];
}

export async function searchWithAnthropic(options: ProviderRequestOptions): Promise<Evidence[]> {
  const response = await postJson(
    options.fetchImpl,
    ANTHROPIC_URL,
    {
      'x-api-key': options.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    {
      model: 'claude-haiku-5-5',
      max_tokens: 4096,
      thinking: { type: 'enabled', budget_tokens: 2048 },
      system:
        instructions +
        ' Use web search. Put each verified workplace on a separate line in this format: ' +
        'Office name | Full street address | Evidence and uncertainty about the job. ' +
        'Attach a web search citation to each line. No title, bullets, markdown, or written URLs. ' +
        'If there is no verified match, return only NONE.',
      messages: [{ role: 'user', content: JSON.stringify(options.query) }],
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
    },
    options.signal,
  );

  if (!isRecord(response) || response.stop_reason !== 'end_turn' || !Array.isArray(response.content)) {
    throw new Error('Incomplete Anthropic response.');
  }
  const content = response.content.filter(isRecord);
  const searches = content.filter((block) => block.type === 'web_search_tool_result' && Array.isArray(block.content));
  if (!searches.length) throw new Error('No successful web search.');

  const sources = collectVerifiedSources(searches);
  const lastSearchIndex = content.lastIndexOf(searches[searches.length - 1]!);
  return readOffices(content.slice(lastSearchIndex + 1), sources);
}
