import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { createCommandArguments, shellValueFromBytes, toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPrintfCommand, formatPrintf } from './index.js';

for (const execute of [formatPrintf, createPrintfCommand().execute]) {
  for (const terminator of [false, true]) {
    test(`${execute === formatPrintf ? 'formatter' : 'command'} reads ordinary arguments linearly${terminator ? ' with --' : ''}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        for (const count of [16, 64, 256]) {
          const values = [...(terminator ? ['--'] : []), '%s', ...Array<string>(count).fill('x')];
          let reads = 0;
          const args = new Proxy(values, {
            get(target, key, receiver) {
              if (typeof key === 'string' && /^(0|[1-9]\d*)$/u.test(key)) reads++;
              return Reflect.get(target, key, receiver);
            },
          });
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const context: CommandContext = Object.freeze({ command: 'printf', args, cwd: '/', env: {}, fs,
            stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
            stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
          assert.deepEqual(await execute(context), { exitCode: 0 });
          assert.equal(Buffer.concat(stdout).toString(), 'x'.repeat(count));
          assert.equal(Buffer.concat(stderr).length, 0);
          assert.ok(reads <= 2 * values.length, `${count} operands caused ${reads} indexed reads`);
          assert.deepEqual(values, [...(terminator ? ['--'] : []), '%s', ...Array<string>(count).fill('x')]);
          assert.equal(Object.isFrozen(values), false);
          assert.equal(context.argumentValues, undefined);
        }
      } finally { await fs.destroy(); }
    });
  }
}

for (const terminator of [false, true]) {
  test(`owned byte arguments retain their identity without per-step slicing${terminator ? ' with --' : ''}`, async t => {
    const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const format = shellValueFromBytes(Uint8Array.of(0xff, 37, 115));
    const operand = shellValueFromBytes(Uint8Array.of(0xfe));
    const argumentValues = createCommandArguments([...(terminator ? ['--'] : []), format, ...Array(64).fill(operand)]);
    const slice = t.mock.method(Object.getPrototypeOf(argumentValues), 'slice');
    const context: CommandContext = Object.freeze({ command: 'printf', args: argumentValues.args, argumentValues, cwd: '/', env: {}, fs,
      stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } });
    try {
      assert.deepEqual(await createPrintfCommand().execute(context), { exitCode: 0 });
      assert.deepEqual(Buffer.concat(stdout), Buffer.from(Array.from({ length: 64 }, () => [0xff, 0xfe]).flat()));
      assert.equal(Buffer.concat(stderr).length, 0);
      assert.ok(slice.mock.callCount() <= 1, `${slice.mock.callCount()} carrier slices for one invocation`);
      assert.equal(context.argumentValues, argumentValues);
      assert.equal(context.args, argumentValues.args);
    } finally { await fs.destroy(); }
  });
}

test('each invocation owns its argument snapshot and observes later caller changes only on the next invocation', async () => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [];
  const args = ['%s%n%s', 'first', 'count', 'second'];
  const context: CommandContext = Object.freeze({ command: 'printf', args, cwd: '/', env: {}, fs,
    stdin: toByteSource(new Uint8Array()), signal: new AbortController().signal,
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } }, stderr: { async write() {} } });
  try {
    assert.deepEqual(await formatPrintf(context, 0, async (name, count) => {
      assert.equal(name, 'count');
      assert.equal(count, 5);
      args[3] = 'changed';
    }), { exitCode: 0 });
    assert.equal(Buffer.concat(stdout).toString(), 'firstsecond');
    stdout.length = 0;
    assert.deepEqual(await formatPrintf(context, 0, async () => {}), { exitCode: 0 });
    assert.equal(Buffer.concat(stdout).toString(), 'firstchanged');
    assert.equal(context.argumentValues, undefined);
    assert.equal(Object.isFrozen(args), false);
  } finally { await fs.destroy(); }
});
