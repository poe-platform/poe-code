import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { Shell } from '../../src/shell/index.js';
import { fdCommands } from '../../src/commands/fd/index.js';
import { fixture } from './helpers.js';

test('bundled fd preserves repeated commands and batch boundaries through shell invocation', async () => {
  const fs = await fixture({ 'a.txt': '', 'b b.txt': '', 'c.txt': '' });
  const shell = new Shell({ fs, cwd: '/work' }).use(fdCommands());
  const calls: string[][] = [];
  let active = 0, peak = 0;
  shell.use({ name: 'fd-execution-probe', setup({ commands }) {
    commands.register({ name: 'inspect', async execute(context) {
      active++;
      peak = Math.max(peak, active);
      await setImmediate();
      calls.push([...context.args]);
      active--;
      await context.stdout.write(new TextEncoder().encode(context.args.join('|') + '\n'));
      return { exitCode: context.args[0] === 'fail' ? 4 : 0 };
    } });
  } });
  try {
    const parallel = await shell.exec('fd -I -j2 -x inspect first {} \\; -x inspect second {/}');
    assert.equal(parallel.exitCode, 0, parallel.stderr);
    assert.equal(parallel.stderr, '');
    assert.equal(peak, 2);
    assert.equal(active, 0);
    assert.deepEqual(parallel.stdout.trim().split('\n').sort(), [
      'first|./a.txt', 'first|./b b.txt', 'first|./c.txt',
      'second|a.txt', 'second|b b.txt', 'second|c.txt',
    ]);
    calls.length = 0;
    const batch = await shell.exec('fd -I --batch-size 2 -X inspect fail {/} \\; -X inspect after {/}');
    assert.equal(batch.exitCode, 1);
    assert.equal(batch.stderr, '');
    assert.equal(batch.stdout, 'fail|a.txt|b b.txt\nafter|a.txt|b b.txt\nfail|c.txt\nafter|c.txt\n');
    assert.deepEqual(calls, [['fail', 'a.txt', 'b b.txt'], ['after', 'a.txt', 'b b.txt'], ['fail', 'c.txt'], ['after', 'c.txt']]);
  } finally { await shell.dispose(); }
});
