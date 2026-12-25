import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';
import { createNodeCommand as createPublicNodeCommand } from './commands/node/index.js';
import { createNodeCommand as createPortableNodeCommand } from './commands/node/browser.js';

for (const [entrypoint, factory] of Object.entries({ embedded: createNodeCommand, public: createPublicNodeCommand, portable: createPortableNodeCommand })) {
  for (const [work, source] of Object.entries({
    infinite: 'while (true) {}',
    finite: 'const end = Date.now() + 300; while (Date.now() < end) {}',
    wait: 'setTimeout(() => console.log("finished"), 5000);',
    ...(entrypoint === 'embedded' ? {
      promise: 'Promise.resolve().then(() => { while (true) {} });',
      nextTick: 'process.nextTick(() => { while (true) {} });',
      timer: 'setTimeout(() => { while (true) {} }, 1);',
      diagnostic: 'const error = new Error("guest"); Object.defineProperty(error, "stack", {get() { while (true) {} }}); throw error;',
    } : {}),
  })) test(`${entrypoint}: caller timer cancels ${work} guest work`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error('caller cancelled');
    let timer: ReturnType<typeof setTimeout> | undefined;
    let started = 0, stdout = '', stderr = '', releases = 0;
    const release = fs.release;
    fs.release = async (...args) => { releases++; return release(...args); };
    try {
      await assert.rejects(Promise.resolve(factory().execute({
        command: 'node', args: ['-e', `
          require('fs').openSync('/retained', 'w');
          process.on('exit', () => console.log('exit'));
          setTimeout(() => console.log('late'), 200);
          console.log('ready');
          ${source}
        `],
        fs, cwd: '/', env: {}, signal: controller.signal, stdin: toByteSource(''),
        ...{ checkBudget() {
          if (started && performance.now() - started >= 1000) throw new Error('independent fallback');
        } },
        stdout: { async write(bytes) {
          stdout += new TextDecoder().decode(bytes);
          if (stdout === 'ready\n') {
            started = performance.now();
            timer = setTimeout(() => controller.abort(reason), 25);
          }
        } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      })), error => error === reason);
      assert.ok(performance.now() - started < 250, 'cancel before finite guest completion or fallback');
      const expected = work === 'diagnostic' ? 'ready\nexit\n' : 'ready\n';
      assert.equal(stdout, expected);
      assert.equal(stderr, '');
      assert.equal(releases, 1);
      await new Promise(resolve => setTimeout(resolve, 210));
      assert.equal(stdout, expected, 'no guest callbacks after cancellation settles');
    } finally { clearTimeout(timer); controller.abort(); await fs.destroy(); }
  });
}
