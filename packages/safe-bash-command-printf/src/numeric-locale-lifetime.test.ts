import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { formatPrintf } from './index.js';

test('numeric locale work is bounded to each invocation and follows mutations at count assignments', async t => {
  const fs = createMemoryFuseFileSystem(), output: Uint8Array[] = [];
  const NumberFormat = Intl.NumberFormat;
  let constructions = 0;
  t.mock.method(Intl, 'NumberFormat', new Proxy(NumberFormat, {
    construct(target, args) { constructions++; return Reflect.construct(target, args); },
  }));
  const env = { LANG: 'de_DE.UTF-8', LC_NUMERIC: '', LC_ALL: '' };
  const context: CommandContext = { command: 'printf', args: ['%08.2f\\n', ...Array<string>(20).fill('1,5')], cwd: '/', env, fs,
    stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
    stdout: { async write(bytes) { output.push(bytes.slice()); } }, stderr: { async write() {} } };
  try {
    assert.deepEqual(await formatPrintf(context), { exitCode: 0 });
    assert.equal(Buffer.concat(output).toString(), '00001,50\n'.repeat(20));
    assert.equal(constructions, 1);
    output.length = 0;
    assert.deepEqual(await formatPrintf(context), { exitCode: 0 });
    assert.equal(constructions, 2, 'a new invocation owns a new locale result');
    output.length = 0;
    const args = ['%.1f%n|%.1f%n|%.1f%n|%.1f', '1,5', 'first', '1.5', 'second', '1,5', 'third', '1.5'];
    assert.deepEqual(await formatPrintf({ ...context, args }, 0, async name => {
      if (name === 'first') env.LC_NUMERIC = 'en_US.UTF-8';
      if (name === 'second') env.LC_ALL = 'de_DE.UTF-8';
      if (name === 'third') env.LC_ALL = 'en_US.UTF-8';
    }), { exitCode: 0 });
    assert.equal(Buffer.concat(output).toString(), '1,5|1.5|1,5|1.5');
    assert.equal(constructions, 6, 'each effective locale change refreshes the invocation result');
  } finally { await fs.destroy(); }
});
