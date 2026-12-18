import assert from 'node:assert/strict';
import test from 'node:test';
import { createFdCommand } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd preserves the owning budget failure without output or invocation', async t => {
  const fs = await fixture({ a: '', b: '' });
  t.after(() => fs.destroy());
  const reason = new Error('owning budget exhausted');
  let checks = 0;
  await assert.rejects(async () => createFdCommand().execute({
    command: 'fd', args: ['-I', '-F', 'missing'], cwd: '/work', env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    checkBudget() { if (++checks === 5) throw reason; },
    stdout: { async write() { assert.fail('no output after budget failure'); } },
    stderr: { async write() { assert.fail('no diagnostic for budget failure'); } },
    async invoke() { assert.fail('no invocation after budget failure'); },
  }), error => error === reason);
  assert.equal(checks, 5);
});
