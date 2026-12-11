import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { collectPackageFiles } from '../packages/package-lint/src/bundle-policy.js';
import { memLintFs } from '../packages/package-lint/src/fixtures.js';

it('ships the shell opt-in without publishing agent harness commands', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest.exports).toHaveProperty('./safe-bash');
  expect(manifest.exports).toHaveProperty('./safe-bash/commands/media');
  expect(Object.keys(manifest.exports).filter(key => key.includes('agent-harness'))).toEqual([]);
  expect(Object.keys(manifest.bin).filter(key => key.startsWith('poe-safe'))).toEqual([]);
  expect(manifest.files.filter((file: string) => !file.startsWith('!') && file.includes('/agent-harness/'))).toEqual([]);
});


it('ships tokenfill as a separate dependency without its corpus copies', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest.dependencies.tokenfill).toBe('^0.0.14');
  expect(manifest.devDependencies).not.toHaveProperty('tokenfill');
  expect(manifest.files).not.toContain('packages/tokenfill/dist');
  expect(manifest.files).toContain('!dist/corpus');
  expect(manifest.files).toContain('!packages/memory/dist/corpus');
});


it('keeps terminal automation and PowerPoint outside the published core', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest.exports).not.toHaveProperty('./pptx');
  for (const name of ['terminal-pilot', 'terminal-pilot-mcp', 'pptx', 'office-package']) {
    expect(manifest.files.some((file: string) => file.startsWith(`packages/${name}/`))).toBe(false);
  }
});

it('ships published-package forwarders without independent workspace runtime copies', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const retained = [
    'dist/index.js',
    'dist/pdf-ast.js',
    'dist/csvkit/index.js',
    'dist/types/pdf-ast/index.d.ts',
    'packages/superintendent/dist/mcp.js',
    'dist/published/safe-bash/core.browser.js',
    'dist/published/safe-bash/commands/media/index.browser.js',
    'dist/published/safe-js/core.browser.js',
    'dist/published/safe-js/workerd.js',
  ];
  const duplicates = [
    'packages/safe-bash/dist/core.browser.js',
    'packages/safe-bash/dist/commands/media/index.browser.js',
    'packages/safe-js/dist/core.browser.js',
    'packages/safe-js/dist/workerd.js',
    'packages/safe-playwright/dist/index.js',
    'packages/remote-execution/dist/providers/custom.js',
    'packages/safe-bash-command-csvkit/dist/errors.js',
    'packages/safe-bash-command-csvkit/dist/python-worker-browser.js',
    'packages/safe-bash-command-csvkit/dist/python-worker-node.js',
    'packages/safe-bash-command-csvkit/THIRD_PARTY_NOTICES.txt',
    'packages/safe-bash-command-git/dist/runtime.js',
    'packages/safe-bash-command-git/dist/git_rust.wasm',
    'packages/safe-bash-command-git/dist/wasm.generated.js',
    'packages/document-converter-rust/dist/document_converter_rust.wasm',
    'packages/safe-bash-command-pandoc/LICENSE',
    'packages/safe-bash-graphviz-engine/LICENSE',
    'dist/metafile.json',
    'packages/safe-bash-command-csvkit/dist/index.js',
    'packages/safe-bash-command-csvkit/dist/codecs/python.js',
    'packages/pdf-ast/dist/index.js',
    'packages/safe-bash-command-soffice/dist/index.js',
    'packages/safe-bash-command-imagemagick/dist/index.js',
    'packages/safe-bash-command-pandoc/dist/index.js',
    'packages/safe-bash-command-dot/dist/index.js',
    'packages/safe-bash-graphviz-engine/dist/index.js',
    'packages/safe-bash-command-neato/dist/index.js',
    'packages/safe-bash-command-svgo/dist/index.js',
  ];
  const files = await collectPackageFiles('/repo', manifest.files, memLintFs(
    Object.fromEntries([...retained, ...duplicates].map(filename => ['/repo/' + filename, 'fixture']))
  ));
  expect([...files].sort()).toEqual(retained.sort());
  for (const specifier of ['./safe-js/core', './safejs/core']) {
    expect(files.has(manifest.exports[specifier].browser.slice(2))).toBe(true);
  }
});
