import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { collectPackageFiles } from '../packages/package-lint/src/bundle-policy.js';
import { memLintFs } from '../packages/package-lint/src/fixtures.js';

it('keeps standalone shell and agent harness commands outside Poe Code', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest.exports).not.toHaveProperty('./safe-bash');
  expect(Object.keys(manifest.exports).filter(key => key.includes('agent-harness'))).toEqual([]);
  expect(Object.keys(manifest.bin).filter(key => key.startsWith('poe-safe'))).toEqual([]);
  expect(manifest.files.filter((file: string) => !file.startsWith('!') && file.includes('/agent-harness/'))).toEqual([]);
});


it('ships token counting without the tokenfill corpus', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest.dependencies).not.toHaveProperty('tokenfill');
  expect(manifest.devDependencies.tokenfill).toBe('^0.0.14');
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
    'dist/bin/poe-superintendent-mcp.js',
    'dist/superintendent-mcp.js',
  ];
  const duplicates = [
    'packages/superintendent/dist/mcp.js',
    'packages/memory/dist/index.js',
    'packages/poe-agent/dist/index.js',
    'packages/toolcraft/dist/runtime.js',
    'packages/superintendent/dist/index.js',
    'packages/agent-traces/dist/index.js',
    'dist/codegen/agent-spawn-py-types.js',
    'dist/codegen/agent-spawn-py-types.d.ts',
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
});

it('keeps standalone execution and document runtimes out of Poe Code', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const removed = [
    '@poe-code/safe-js', 'mcp-protocol-rust', 'safe-bash-command-rg',
    'gray-matter', 'console-table-printer', 'mustache', 'ignore', 'tokenfill',
    '@poe-code/pdf-ast', '@poe-code/image-ast', '@poe-code/spreadsheet-ast',
    'safe-bash-command-csvkit', 'safe-bash-command-xan',
    'safe-bash-command-exiftool', 'safe-bash-media-engine'
  ];
  for (const name of removed) {
    expect(manifest.dependencies, name).not.toHaveProperty(name);
    expect(manifest.peerDependencies, name).not.toHaveProperty(name);
    expect(manifest.bundleDependencies, name).not.toContain(name);
  }
  expect(manifest.dependencies).not.toHaveProperty('@poe-platform/safe-bash');
  expect(manifest.bundleDependencies).not.toContain('@poe-platform/safe-bash');
  expect(manifest.peerDependencies['@poe-platform/safe-bash']).toBe(manifest.peerDependencies['@poe-platform/safe-fs']);
  expect(Object.keys(manifest.exports).filter(key => key === './safe-bash' || key.startsWith('./safe-bash/')).sort()).toEqual([
    './safe-bash/falstad', './safe-bash/falstad/browser'
  ]);
  for (const prefix of ['./safe-js', './safejs', './csvkit', './ssconvert', './media']) {
    expect(Object.keys(manifest.exports).filter(key => key === prefix || key.startsWith(prefix + '/'))).toEqual([]);
  }
});
