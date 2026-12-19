import { AI_PROVIDERS, isProvider, type Provider } from '../shared/providers.js';
import { isRecord, stringField } from '../sources/json.js';
import type { Answer, Evidence, Query } from '../sources/research/types.js';
import { readSourceUrl } from './citation.js';
import { readGoogleResult } from './google.js';

export { isProvider, type Answer, type Evidence, type Provider, type Query };

export const providers: Record<Provider, string> = {
  openai: AI_PROVIDERS.openai.label,
  anthropic: AI_PROVIDERS.anthropic.label,
  gemini: AI_PROVIDERS.gemini.label,
};

const INVALID_RESPONSE = 'The background service returned an invalid answer.';

export async function beginResearch(query: Query, requestId: string): Promise<string> {
  const response = await sendResearchMessage({ type: 'research:start', query, requestId });
  const id = stringField(response, 'id');
  if (response.status !== 'pending' || !id) throw new Error(INVALID_RESPONSE);
  return id;
}

export async function checkResearch(id: string): Promise<Answer | null> {
  const response = await sendResearchMessage({ type: 'research:status', id });
  if (response.status === 'pending') return null;
  if (response.status !== 'complete' || !isRecord(response.answer)) throw new Error(INVALID_RESPONSE);
  const { answer } = response;
  if (answer.kind === 'google') return { kind: 'google', result: readGoogleResult(answer.result) };
  if (answer.kind === 'offices' && Array.isArray(answer.offices)) {
    return { kind: 'offices', offices: answer.offices.map(readOffice) };
  }
  throw new Error(INVALID_RESPONSE);
}

async function sendResearchMessage(message: Record<string, unknown>): Promise<Record<string, unknown>> {
  let data: unknown;
  try {
    data = await chrome.runtime.sendMessage(message);
  } catch {
    throw new Error('Could not reach the Office Finder background service. Reload the extension and try again.');
  }
  if (!isRecord(data)) throw new Error(INVALID_RESPONSE);
  if (data.status === 'error') throw new Error(stringField(data, 'message') ?? INVALID_RESPONSE);
  return data;
}

function readOffice(value: unknown): Evidence {
  if (!isRecord(value)) throw new Error(INVALID_RESPONSE);
  const name = stringField(value, 'name');
  const address = stringField(value, 'address');
  const evidence = stringField(value, 'evidence');
  if (!name || !address || !evidence) throw new Error(INVALID_RESPONSE);
  return { name, address, evidence, sourceUrl: readSourceUrl(value.sourceUrl) };
}
