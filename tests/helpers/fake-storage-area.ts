import type { StorageAreaLike } from '../../src/background/storage';

export function createFakeStorageArea(initial: Record<string, unknown> = {}): StorageAreaLike & { items: Map<string, unknown> } {
  const items = new Map(Object.entries(initial));
  return {
    items,
    async get(keys) {
      const wanted = keys === null || keys === undefined ? [...items.keys()] : [keys].flat();
      return Object.fromEntries(wanted.filter((key) => items.has(key)).map((key) => [key, items.get(key)]));
    },
    async set(values) {
      Object.entries(values).forEach(([key, value]) => items.set(key, value));
    },
    async remove(keys) {
      [keys].flat().forEach((key) => items.delete(key));
    },
  };
}
