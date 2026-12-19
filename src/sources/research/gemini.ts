import { isRecord, type JsonRecord } from '../json.js';
import { instructions, publicSource } from './evidence.js';
import { postJson } from './request.js';
import type { Citation, GoogleResult, ProviderRequestOptions } from './types.js';

const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';

function collectSuggestions(steps: JsonRecord[]): string[] {
  const suggestions: string[] = [];
  for (const step of steps) {
    if (step.type !== 'google_search_result' || !Array.isArray(step.result)) continue;
    for (const item of step.result) {
      if (isRecord(item) && typeof item.search_suggestions === 'string' && item.search_suggestions.trim()) {
        suggestions.push(item.search_suggestions);
      }
    }
  }
  return suggestions;
}

function collectCitations(parts: JsonRecord[]): Citation[] {
  const citations = new Map<string, Citation>();
  for (const part of parts) {
    if (!Array.isArray(part.annotations)) continue;
    for (const note of part.annotations) {
      if (!isRecord(note) || note.type !== 'url_citation') continue;
      const url = publicSource(note.url);
      if (!url) continue;
      const title = typeof note.title === 'string' && note.title.trim() ? note.title : new URL(url).hostname;
      citations.set(url, { title, url });
    }
  }
  return [...citations.values()];
}

export async function searchWithGemini(options: ProviderRequestOptions): Promise<GoogleResult> {
  const response = await postJson(
    options.fetchImpl,
    GEMINI_URL,
    {
      'x-goog-api-key': options.apiKey,
      'Api-Revision': '2026-05-20',
    },
    {
      model: 'gemini-3.1-flash-lite',
      store: false,
      system_instruction:
        instructions +
        ' Use Google Search. Write short plain-text paragraphs with inline citations, one per location. ' +
        'Do not use markdown or print URLs. State explicitly if you cannot verify a workplace.',
      input: JSON.stringify(options.query),
      tools: [{ type: 'google_search' }],
      generation_config: { max_output_tokens: 3000, thinking_level: 'medium' },
    },
    options.signal,
  );

  if (!isRecord(response) || response.status !== 'completed' || !Array.isArray(response.steps)) {
    throw new Error('Incomplete Gemini response.');
  }
  const steps = response.steps.filter(isRecord);
  const answer = steps.findLast((step) => step.type === 'model_output');
  const content = answer && Array.isArray(answer.content) ? answer.content.filter(isRecord) : [];
  const parts = content.filter((part) => part.type === 'text' && typeof part.text === 'string');
  const text = parts.map((part) => part.text as string).join('');
  const suggestions = collectSuggestions(steps);
  const citations = collectCitations(parts);

  if (!text.trim() || !citations.length || !suggestions.length) {
    throw new Error('Missing Gemini search evidence.');
  }
  return { text, citations, suggestions: [...new Set(suggestions)].join('') };
}
