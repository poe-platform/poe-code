import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for (const name of ['stream/web', 'node:stream/web']) {
  for (const mode of ['CommonJS', 'static ESM', 'dynamic ESM']) {
    test(`${name} shares global Web Stream constructors and runs transforms through ${mode}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      let stdout = '', stderr = '';
      const result = await createNodeCommand().execute({
        command: 'node', args: [...(mode === 'static ESM' ? ['--input-type=module'] : []), '-e', `
          ${mode === 'static ESM'
            ? `import web, {ReadableStream as R, WritableStream as W, TransformStream as T} from '${name}';`
            : ''}
          async function main() {
            ${mode === 'static ESM' ? '' : `const web = ${mode === 'CommonJS' ? `require('${name}')` : `(await import('${name}'))`};
              const {ReadableStream:R, WritableStream:W, TransformStream:T} = web;`}
            const a = require('assert/strict');
            const builtin = require('stream/web');
            a.equal(builtin, require('node:stream/web'));
            a.equal(builtin, process.getBuiltinModule('${name}'));
            a.equal(${mode === 'dynamic ESM' ? 'web.default' : 'web'}, builtin);
            console.log(R === ReadableStream, W === WritableStream, T === TransformStream);
            const out = [];
            await new R({start(c) {c.enqueue('ab'); c.enqueue('cd'); c.close();}})
              .pipeThrough(new T({transform(x, c) {c.enqueue(x.toUpperCase());}}))
              .pipeTo(new W({write(x) {out.push(x);}}));
            console.log(JSON.stringify(out));
          }
          main().catch(error => {console.error(error); process.exitCode = 1;});
        `], fs, cwd: '/', env: {}, signal: AbortSignal.timeout(5000), stdin: toByteSource(''),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, '');
      assert.equal(stdout, 'true true true\n["AB","CD"]\n');
    });
  }
}
