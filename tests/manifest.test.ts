import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { createPublicKey } from 'node:crypto';

const root = join(__dirname, '..');
const manifest = JSON.parse(readFileSync(join(root, 'manifest.json'), 'utf8'));
const packageJson = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

describe('the office finder manifest', () => {
  it('opens a toolbar popup with a module background service worker and no content scripts', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.action.default_popup).toBe('popup/popup.html');
    expect(manifest.background).toEqual({ service_worker: 'background/worker.js', type: 'module' });
    expect(manifest.content_scripts).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
  });

  it('requests on-demand active-tab scripting, alarms, LinkedIn host access for toolbar action state, and optional Google and AI provider hosts', () => {
    expect(manifest.permissions).toEqual(['storage', 'activeTab', 'scripting', 'alarms']);
    expect(manifest.host_permissions).toEqual(['https://*.linkedin.com/*']);
    expect(manifest.optional_host_permissions).toEqual([
      'https://places.googleapis.com/*',
      'https://routes.googleapis.com/*',
      'https://api.openai.com/*',
      'https://api.anthropic.com/*',
      'https://generativelanguage.googleapis.com/*',
    ]);
    expect(manifest.content_security_policy.extension_pages).toBe(
      "script-src 'self'; object-src 'none'; connect-src https://places.googleapis.com https://routes.googleapis.com https://api.openai.com https://api.anthropic.com https://generativelanguage.googleapis.com;",
    );
  });

  it('uses a stable public key for the extension origin', () => {
    expect(createPublicKey({ key: Buffer.from(manifest.key, 'base64'), format: 'der', type: 'spki' }).type).toBe('public');
  });

  it('includes source for its pages, service worker, and icons', () => {
    for (const page of [manifest.options_ui.page, manifest.action.default_popup]) expect(existsSync(join(root, 'src', page))).toBe(true);
    expect(existsSync(join(root, 'src', manifest.background.service_worker.replace(/\.js$/, '.ts')))).toBe(true);
    for (const icon of Object.values<string>(manifest.icons)) expect(existsSync(join(root, icon))).toBe(true);
  });

  it('keeps the version in step with package.json', () => expect(manifest.version).toBe(packageJson.version));
});
