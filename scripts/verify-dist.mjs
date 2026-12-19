import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const dist = process.argv[2] ?? 'dist';
const read = path => readFileSync(join(dist, path), 'utf8');
const manifest = JSON.parse(read('manifest.json'));
if (!manifest.background?.service_worker || manifest.background.type !== 'module') {
  throw new Error('Manifest must declare a module background service worker.');
}
const entries = [manifest.action.default_popup, manifest.options_ui.page, manifest.background.service_worker];
const paths = new Set(Object.values(manifest.icons));
function verify(path) {
  if (paths.has(path)) return;
  paths.add(path);
  const source = read(path);
  const references = path.endsWith('.html') ? /<(?:script|link)\b[^>]*(?:src|href)="([^"]+)"/g : /\bfrom ['"](\.[^'"]+)['"]/g;
  for (const [, file] of source.matchAll(references)) verify(join(path, '..', file));
}
entries.forEach(verify);
for (const path of paths) if (!existsSync(join(dist, path))) throw new Error('Missing file: ' + path);
for (const file of readdirSync(dist, {recursive: true, withFileTypes: true})) {
  if (file.isFile() && !/\.(?:js|css|html|png|json)$/.test(file.name)) throw new Error('Unexpected file: ' + file.name);
}
if (manifest.content_scripts) throw new Error('No page content scripts are expected.');
console.log('Verified the popup, options, service worker, imports, icons, and extension boundaries.');
