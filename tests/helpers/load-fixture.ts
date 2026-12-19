import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function loadFixture(name: string): string {
  return readFileSync(join(__dirname, '..', 'fixtures', name), 'utf8');
}

export function loadJsonFixture(name: string): unknown {
  return JSON.parse(loadFixture(name));
}
