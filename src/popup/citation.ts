import { publicSource } from '../sources/research/evidence.js';

export function readSourceUrl(value: unknown): string {
  const url = publicSource(value);
  if (!url) throw new Error('The research response included an invalid source URL.');
  return url;
}
