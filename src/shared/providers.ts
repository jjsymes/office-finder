export const AI_PROVIDERS = {
  openai: {
    label: 'OpenAI',
    origin: 'https://api.openai.com/*',
    storageKey: 'settings:openaiApiKey',
  },
  anthropic: {
    label: 'Anthropic',
    origin: 'https://api.anthropic.com/*',
    storageKey: 'settings:anthropicApiKey',
  },
  gemini: {
    label: 'Google Gemini',
    origin: 'https://generativelanguage.googleapis.com/*',
    storageKey: 'settings:geminiApiKey',
  },
} as const;

export type Provider = keyof typeof AI_PROVIDERS;

export function isProvider(value: unknown): value is Provider {
  return typeof value === 'string' && Object.hasOwn(AI_PROVIDERS, value);
}
