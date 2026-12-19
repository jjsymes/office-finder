import type { Provider } from '../../shared/providers.js';

export type ResearchInput = {
  company: string;
  location: string;
  clue: string;
};

export type Query = ResearchInput & {
  provider: Provider;
};

export type Evidence = {
  name: string;
  address: string;
  evidence: string;
  sourceUrl: string;
};

export type Citation = {
  title: string;
  url: string;
};

export interface GoogleResult {
  text: string;
  citations: Citation[];
  suggestions: string;
}

export type Answer =
  | { kind: 'offices'; offices: Evidence[] }
  | { kind: 'google'; result: GoogleResult };

export interface ProviderRequestOptions {
  query: ResearchInput;
  apiKey: string;
  fetchImpl: typeof fetch;
  signal: AbortSignal;
}
