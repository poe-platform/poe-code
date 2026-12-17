import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile } from '@poe-code/safe-fs/core';
import { toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createPythonCommands } from './index.js';

const encoder = new TextEncoder();
async function fixture(t: TestContext, source: string, overrides: Partial<CommandContext>) {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  let stdout = '', stderr = '';
  const context: CommandContext = {
    command: 'python3', args: ['-u', '-c', source], cwd: '/', env: {}, fs,
    signal: t.signal, stdin: toByteSource(''), stdinIsDefault: false,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...overrides,
  };
  return { context, fs, async run() {
    return { ...await createPythonCommands()[1]!.execute(context), stdout, stderr };
  } };
}

test('default Python executes without pulling unused stdin', async t => {
  let pulls = 0;
  const f = await fixture(t, 'open("result", "w").write("done")\nprint(42)', {
    stdin: { [Symbol.asyncIterator]() { return { async next() { pulls++; throw new Error('producer must not be read'); } }; } },
  });
  assert.deepEqual(await f.run(), { exitCode: 0, stdout: '42\n', stderr: '' });
  assert.equal(pulls, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, '/result')), 'done');
});

test('default Python can print then read one line without draining the producer', async t => {
  let output = '', pulls = 0, returned = false;
  const f = await fixture(t, 'import sys\nprint("ready")\nprint(sys.stdin.readline(), end="")', {
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
    stdin: { async *[Symbol.asyncIterator]() {
      try {
        pulls++;
        assert.equal(output, 'ready\n');
        yield encoder.encode('first\n');
        pulls++;
        throw new Error('producer has no more data yet');
      } finally { returned = true; }
    } },
  });
  assert.deepEqual(await f.run(), { exitCode: 0, stdout: '', stderr: '' });
  assert.equal(output, 'ready\nfirst\n');
  assert.equal(pulls, 1);
  assert.equal(returned, true);
});

test('default Python retains partial chunks and reads binary stdin through EOF', async t => {
  const bytes = Uint8Array.from({ length: 65539 }, (_, index) => index % 256);
  const f = await fixture(t, 'import sys\na = sys.stdin.buffer.read(3)\nb = sys.stdin.buffer.read()\nopen("result", "wb").write(a + b)\nprint(len(a), len(b), sys.stdin.buffer.read())', {
    stdin: { async *[Symbol.asyncIterator]() {
      yield new Uint8Array();
      yield bytes;
      yield new Uint8Array();
      yield encoder.encode('end');
    } },
  });
  assert.deepEqual(await f.run(), { exitCode: 0, stdout: "3 65539 b''\n", stderr: '' });
  assert.deepEqual(await readFuseFile(f.fs, '/result'), new Uint8Array([...bytes, ...encoder.encode('end')]));
});

test('default Python applies the cumulative shell input budget when reading', async t => {
  const checked: number[] = [];
  const f = await fixture(t, 'import sys\nsys.stdin.read()\nprint("escaped")', {
    stdin: { async *[Symbol.asyncIterator]() { yield encoder.encode('abc'); yield encoder.encode('def'); } },
    inputBudget: { maxBytes: 5, check(total) { checked.push(total); if (total > 5) throw new Error('shell input limit'); } },
  });
  const result = await f.run();
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /input.*limit/);
  assert.deepEqual(checked, [3, 6]);
});

test('default Python cancels a pending stdin read and retires the iterator', async t => {
  const controller = new AbortController(), reason = new Error('cancel stdin');
  let returned = false;
  const f = await fixture(t, 'import sys\nsys.stdin.read()', {
    signal: controller.signal,
    stdin: { [Symbol.asyncIterator]() { return {
      next() { controller.abort(reason); return new Promise<IteratorResult<Uint8Array>>(() => {}); },
      async return() { returned = true; return { done: true, value: undefined }; },
    }; } },
  });
  await assert.rejects(f.run(), error => error === reason);
  assert.equal(returned, true);
});

test('stdin waits pause the active execution budget', async t => {
  let now = 0;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(performance, 'now', () => now);
  const f = await fixture(t, 'import sys\nprint(sys.stdin.read())', {
    stdin: { async *[Symbol.asyncIterator]() {
      now += 120_000;
      t.mock.timers.tick(120_000);
      yield encoder.encode('ready');
    } },
  });
  assert.deepEqual(await f.run(), { exitCode: 0, stdout: 'ready\n', stderr: '' });
});
