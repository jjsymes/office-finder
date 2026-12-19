export function isPresent(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim() !== '';
}

export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/** Lower-cased, accent-free, whitespace-collapsed form for comparisons. */
export function fold(text: string): string {
  return collapseWhitespace(text).normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
}

export function containsPhrase(haystack: string, phrase: string): boolean {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(fold(phrase))}(?![\\p{L}\\p{N}])`, 'u');
  return pattern.test(fold(haystack));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
