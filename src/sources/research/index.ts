import type { Provider } from '../../shared/providers.js';
import { searchWithAnthropic } from './anthropic.js';
import { searchWithGemini } from './gemini.js';
import { searchWithOpenAI } from './openai.js';
import type { Answer, ProviderRequestOptions } from './types.js';

export async function searchWithProvider(provider: Provider, options: ProviderRequestOptions): Promise<Answer> {
  switch (provider) {
    case 'openai':
      return { kind: 'offices', offices: await searchWithOpenAI(options) };
    case 'anthropic':
      return { kind: 'offices', offices: await searchWithAnthropic(options) };
    case 'gemini':
      return { kind: 'google', result: await searchWithGemini(options) };
  }
}
