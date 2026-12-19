import { isRecord, stringField, type JsonRecord } from '../json.js';
import { instructions, publicSource } from './evidence.js';
import { postJson } from './request.js';
import type { Evidence, ProviderRequestOptions, ResearchInput } from './types.js';

const OPENAI_URL = 'https://api.openai.com/v1/responses';
const OFFICE_FIELDS = ['name', 'address', 'evidence', 'sourceUrl'] as const;
const OFFICE_SCHEMA = {
  type: 'object',
  required: [...OFFICE_FIELDS],
  properties: Object.fromEntries(OFFICE_FIELDS.map((field) => [field, { type: 'string' }])),
  additionalProperties: false,
};

function requestBody(query: ResearchInput) {
  return {
    model: 'gpt-5.4-mini',
    instructions:
      instructions +
      ' Return an empty offices array when none are verified. ' +
      'Copy exact HTTPS source URLs from web search results. No links or markup in the other fields.',
    input: JSON.stringify(query),
    store: false,
    reasoning: { effort: 'medium' },
    tools: [{ type: 'web_search', search_context_size: 'medium' }],
    tool_choice: 'required',
    include: ['web_search_call.action.sources'],
    max_tool_calls: 5,
    max_output_tokens: 3000,
    text: {
      format: {
        type: 'json_schema',
        name: 'office_search',
        strict: true,
        schema: {
          type: 'object',
          properties: { offices: { type: 'array', items: OFFICE_SCHEMA } },
          required: ['offices'],
          additionalProperties: false,
        },
      },
    },
  };
}

function collectSourceUrls(searches: JsonRecord[], outputText: JsonRecord): Set<string> {
  const urls = new Set<string>();
  for (const search of searches) {
    const action = isRecord(search.action) ? search.action : null;
    const sources = action && Array.isArray(action.sources) ? action.sources : [];
    for (const source of sources) {
      const normalized = isRecord(source) ? publicSource(source.url) : null;
      if (normalized) urls.add(normalized);
    }
  }
  const annotations = Array.isArray(outputText.annotations) ? outputText.annotations : [];
  for (const annotation of annotations) {
    if (!isRecord(annotation) || annotation.type !== 'url_citation') continue;
    const normalized = publicSource(annotation.url);
    if (normalized) urls.add(normalized);
  }
  return urls;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function readOffices(response: unknown): Evidence[] | null {
  if (!isRecord(response) || response.status !== 'completed' || !Array.isArray(response.output)) return null;
  const output = response.output.filter(isRecord);
  const searches = output.filter((item) => item.type === 'web_search_call' && item.status === 'completed');
  const message = output.findLast((item) => item.type === 'message');
  const content = message && Array.isArray(message.content) ? message.content.filter(isRecord) : [];
  const outputText = content.find((item) => item.type === 'output_text' && typeof item.text === 'string');
  if (!outputText || !searches.length || typeof outputText.text !== 'string') return null;

  const parsed = parseJson(outputText.text);
  if (!isRecord(parsed) || !Array.isArray(parsed.offices)) return null;

  const sources = collectSourceUrls(searches, outputText);
  const verified = new Map<string, Evidence>();
  for (const candidate of parsed.offices) {
    if (!isRecord(candidate)) continue;
    const name = stringField(candidate, 'name');
    const address = stringField(candidate, 'address');
    const evidence = stringField(candidate, 'evidence');
    const sourceUrl = publicSource(candidate.sourceUrl);
    if (!name || !address || !evidence || !sourceUrl || !sources.has(sourceUrl)) continue;
    verified.set(address.toLowerCase(), { name, address, evidence, sourceUrl });
    if (verified.size === 5) break;
  }
  return parsed.offices.length && !verified.size ? null : [...verified.values()];
}

export async function searchWithOpenAI(options: ProviderRequestOptions): Promise<Evidence[]> {
  const headers = { Authorization: 'Bearer ' + options.apiKey };
  const response = await postJson(options.fetchImpl, OPENAI_URL, headers, requestBody(options.query), options.signal);
  const offices = readOffices(response);
  if (!offices) throw new Error('Missing search evidence.');
  return offices;
}
