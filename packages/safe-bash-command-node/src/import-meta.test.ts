import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, dirname, toByteSource } from '@poe-code/safe-fs/core';
import { mkdirFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createNodeCommand } from './index.js';

async function run(files: Record<string, string>, entry = '/app/main.mjs', links: Record<string, string> = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = '', stderr = '';
  try {
    for (const [filename, content] of Object.entries(files)) {
      await mkdirFusePath(fs, dirname(filename), { recursive: true });
      await writeFuseFile(fs, filename, new TextEncoder().encode(content));
    }
    for (const [filename, target] of Object.entries(links)) await symlinkFusePath(fs, target, filename);
    const result = await createNodeCommand().execute({
      command: 'node', args: [entry], fs, cwd: '/app', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, '');
    return stdout;
  } finally { await fs.destroy(); }
}

for (const [entry, url] of [
  ['/app/main.mjs', 'file:///app/main.mjs'],
  ['/app/with spaces/main file.mjs', 'file:///app/with%20spaces/main%20file.mjs'],
  ['/app/café/雪 #?%\\.mjs', 'file:///app/caf%C3%A9/%E9%9B%AA%20%23%3F%25%5C.mjs'],
  ['/app/!$&\'()+,:;=@[]^|~"<>`{}\t\n.mjs', 'file:///app/!$&\'()+,:;=@%5B%5D%5E%7C%7E%22%3C%3E%60%7B%7D%09%0A.mjs'],
] as const) {
  test(`import.meta.url reads a sibling asset from ${entry}`, async () => {
    assert.equal(await run({
      [entry]: `import fs from 'node:fs';
        console.log(import.meta.url);
        console.log(fs.readFileSync(new URL('./data.txt', import.meta.url), 'utf8'));`,
      [dirname(entry) + '/data.txt']: 'REPORT DATA',
    }, entry), url + '\nREPORT DATA\n');
  });
}

test('imported modules keep their own canonical metadata and cached identity', async () => {
  assert.equal(await run({
    '/app/main.mjs': `import {read, meta} from './alias.mjs';
      const again = await import('./lib/helper.mjs');
      console.log(read(), meta === again.meta, meta.url);`,
    '/app/lib/helper.mjs': `#!/usr/bin/env node
      import fs from 'node:fs';
      export const meta = import.meta;
      export function read() { return fs.readFileSync(new URL('./data.txt', import.meta.url), 'utf8'); }`,
    '/app/data.txt': 'WRONG DIRECTORY',
    '/app/lib/data.txt': 'REPORT DATA',
  }, undefined, { '/app/alias.mjs': 'lib/helper.mjs' }), 'REPORT DATA true file:///app/lib/helper.mjs\n');
});

test('entry metadata and imports use the canonical virtual file behind a symlink', async () => {
  assert.equal(await run({
    '/app/lib/main.mjs': `import './helper.mjs'; console.log(import.meta.url);`,
    '/app/lib/helper.mjs': `console.log(import.meta.url);`,
  }, '/app/main.mjs', { '/app/main.mjs': 'lib/main.mjs' }), 'file:///app/lib/helper.mjs\nfile:///app/lib/main.mjs\n');
});

test('cyclic imports can read metadata before the exporting module body runs', async () => {
  assert.equal(await run({
    '/app/main.mjs': `import './helper.mjs'; export function location() { return import.meta.url; }`,
    '/app/helper.mjs': `import {location} from './main.mjs'; console.log(location());`,
  }), 'file:///app/main.mjs\n');
});

test('syntax-detected and package-selected ES modules receive metadata', async () => {
  for (const files of [{}, { '/app/package.json': '{"type":"module"}' }]) {
    assert.equal(await run({
      ...files,
      '/app/main.mjs': `import value from './helper.js'; console.log(import.meta.url, value);`,
      '/app/helper.js': `export default import.meta.url;`,
    }), 'file:///app/main.mjs file:///app/helper.js\n');
  }
});

test('ESM cwd-relative reads and CommonJS dirname reads remain unchanged', async () => {
  for (const [entry, source] of [
    ['/app/main.mjs', `import fs from 'node:fs'; console.log(fs.readFileSync('./data.txt', 'utf8'));`],
    ['/app/main.cjs', `console.log(require('fs').readFileSync(__dirname + '/data.txt', 'utf8'));`],
  ] as const) {
    assert.equal(await run({ [entry]: source, '/app/data.txt': 'REPORT DATA' }, entry), 'REPORT DATA\n');
  }
});
