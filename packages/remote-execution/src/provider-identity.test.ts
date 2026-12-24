import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';

// Dependency updates require a reviewed receipt and rerun of the provider
// interface/bundle contracts. These pins do not qualify cloud execution.
it.each([
  { directory: '../cloudflare/', sdk: '@cloudflare/sandbox', version: '0.12.9', digest: 'fe2edee000e4d8f4987a2c67ba61fc3df3e4ede3f1e51be24e87dfad2eeff12f' },
  { directory: '../modal/', sdk: 'modal', version: '0.10.1', digest: '0c64ddb6f30b9ef8876a97ba963c229d452175853e25663215c24082b2ddcf74' },
])('gates $sdk dependency and transitive lock identity drift', async ({ directory, sdk, version, digest }) => {
  const manifest = JSON.parse(await readFile(new URL(directory + 'package.json', import.meta.url), 'utf8'));
  const bytes = await readFile(new URL(directory + 'package-lock.json', import.meta.url));
  const lock = JSON.parse(bytes.toString('utf8'));
  expect(manifest.dependencies[sdk]).toBe(version);
  expect(lock.packages['node_modules/' + sdk].version).toBe(version);
  expect(createHash('sha256').update(bytes).digest('hex')).toBe(digest);
});
