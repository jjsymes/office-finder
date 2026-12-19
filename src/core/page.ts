import { collapseWhitespace } from './text.js';

const LEGAL_SUFFIX =
  /[\s,]+(?:inc|incorporated|corp|corporation|co|ltd|limited|llc|llp|plc|gmbh|ag|sa|s\.a|se|nv|bv|ab|asa|oy|oyj|pty|srl|spa|s\.p\.a|kg|kk)\.?$/i;

export function normaliseCompanyName(text: string): string {
  return collapseWhitespace(text);
}

export function nameVariants(name: string): string[] {
  const withoutSuffix = stripLegalSuffixes(name);
  return withoutSuffix && withoutSuffix !== name ? [name, withoutSuffix] : [name];
}

function stripLegalSuffixes(name: string): string {
  let current = collapseWhitespace(name);
  let previous;
  do {
    previous = current;
    current = current.replace(LEGAL_SUFFIX, '').replace(/[\s,]+$/, '');
  } while (current !== previous && current !== '');
  return current;
}
