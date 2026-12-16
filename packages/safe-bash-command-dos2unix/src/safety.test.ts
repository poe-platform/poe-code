import { readFuseDirectory, readFuseFile, removeFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { toByteSource, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { syncCommandEvaluators } from "safe-bash-contracts/runtime-control";
import { createDos2unixCommand, evalSyncLineEndings, type LineEndingLimits } from "./index.js";

test("sync conversion preserves supported ascii flags and defers unsupported options without writes", () => {
  const encoder = new TextEncoder();
  const source = encoder.encode("first\r\nsecond\r\n");
  for (const args of [[], ["-ascii"], ["-c", "ASCII"], ["--convmode", "ascii"]]) {
    assert.deepEqual(evalSyncLineEndings("dos2unix", source, args), encoder.encode("first\nsecond\n"));
  }
  assert.deepEqual(evalSyncLineEndings("unix2dos", encoder.encode("first\nsecond"), ["-e"]), encoder.encode("first\r\nsecond\r\n"));
  for (const name of ["dos2unix", "unix2dos"] as const) {
    for (const args of [["-cascii"], ["--convmode=ascii"], ["-cmac"], ["-c", "mac"], ["--convmode=mac"], ["--convmode", "iso"]]) {
      let reads = 0, writes = 0;
      assert.equal(evalSyncLineEndings(name, source, [...args, "-q", "input"], () => {reads++;return source;}, () => {writes++;return true;}), undefined);
      assert.equal(reads, 0);assert.equal(writes, 0);
    }
  }
});

test('the command workspace owns synchronous line-ending registration', () => {
  assert.equal(syncCommandEvaluators.evalSyncLineEndings, evalSyncLineEndings);
  assert.deepEqual(syncCommandEvaluators.evalSyncLineEndings!('dos2unix', Uint8Array.of(65, 13, 10), []), Uint8Array.of(65, 10));
});

for (const name of ['dos2unix', 'unix2dos'] as const) test(`${name}: mac conversion defers before synchronous file access`, () => {
  for (const mode of [['-c', 'mac'], ['-cmac'], ['--convmode', 'mac'], ['--convmode=mac']]) {
    assert.equal(evalSyncLineEndings(name, Uint8Array.of(65, 13, 10), mode), undefined);
    assert.equal(evalSyncLineEndings(name, undefined, ['-q', ...mode, '/input'],
      () => assert.fail('unsupported mode must defer before reading'),
      () => assert.fail('unsupported mode must defer before writing')), undefined);
  }
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function view(memory: FuseFileSystem, overrides: object): FuseFileSystem {
  return new Proxy(memory, { get(target, key) {
    if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
    const value = Reflect.get(target, key);
    return typeof value === 'function' ? value.bind(target) : value;
  } });
}

for (const [name, create] of [['dos2unix', createDos2unixCommand]] as const) {
  async function run(overrides: Partial<CommandContext> = {}, limits: Partial<LineEndingLimits> = {}) {
    const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
    const result = await create({ limits }).execute({ command: name, args: [], fs: createMemoryFuseFileSystem(), cwd: '/', env: { LC_ALL: 'C.UTF-8' }, signal: new AbortController().signal,
      stdin: toByteSource('A\r\n'), stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, ...overrides });
    return { ...result, stdout: Buffer.concat(stdout).toString('hex'), stderr: Buffer.concat(stderr).toString() };
  }

  test(`${name}: supported ASCII options preserve exact conversion bytes`, async () => {
    for (const args of [[], ['-ascii'], ['-c', 'ASCII'], ['--convmode', 'ascii']]) {
      assert.deepEqual(await run({ args }), { exitCode: 0, stdout: '410a', stderr: '' });
    }
  });

  for (const argument of ['-cascii', '--convmode=ascii']) test(`${name}: rejects ${argument} before acquiring input`, async () => {
    const result = await run({ args: [argument], stdin: { [Symbol.asyncIterator]() { assert.fail('unsupported options must not acquire input'); } } });
    assert.deepEqual(result, { exitCode: 1, stdout: '', stderr: `${name}: unsupported option in virtual profile: ${argument}\n` });
  });

  test(`${name}: chunk copy must not consult producer iterator`, async () => {
    let calls = 0;
    const bytes = Uint8Array.of(65, 13, 10);
    Object.defineProperty(bytes, Symbol.iterator, { value: function* () { calls++; yield 66; yield 10; } });
    const result = await run({ stdin: { async *[Symbol.asyncIterator]() { yield bytes; } } });
    assert.equal(calls, 0);
    assert.equal(result.stdout, '410a');
  });

  test(`${name}: intrinsic chunk extent is charged despite own length`, async () => {
    const bytes = Uint8Array.of(65, 13, 10);
    Object.defineProperty(bytes, 'length', { value: 0 });
    const result = await run({ stdin: { async *[Symbol.asyncIterator]() { yield bytes; } } }, { maxInputBytes: 2 });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /input bytes limit exceeded/);
    assert.equal(result.stdout, '');
  });

  test(`${name}: native read extent cannot bypass input admission`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, '/in', Buffer.from('A\r\n'));
    const bytes = Uint8Array.of(65, 13, 10);
    Object.defineProperty(bytes, 'length', { value: 0 });
    const fs = view(memory, { read: async () => bytes });
    const result = await run({ args: ['-q', 'in'], fs }, { maxInputBytes: 2 });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(memory, '/in')).toString(), 'A\r\n');
    assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['in']);
  });

  test(`${name}: publication reads use intrinsic byte extent`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, '/in', Buffer.from('A\r\n'));
    const fs = view(memory, { read: async (...args: Parameters<FuseFileSystem['read']>) => {
      const bytes = await memory.read(...args);
      Object.defineProperty(bytes, 'length', { value: 0 });
      return bytes;
    } });
    const result = await run({ args: ['-q', 'in'], fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(Buffer.from(await readFuseFile(memory, '/in')).toString(), 'A\n');
  });

  test(`${name}: producer reuse leaves owned prefix intact`, async () => {
    const bytes = Uint8Array.of(65, 13);
    const result = await run({ stdin: { async *[Symbol.asyncIterator]() { try { yield bytes; bytes.set([10, 66]); yield bytes; } finally { bytes.fill(0); } } } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, '410a42');
  });

  for (const reason of [false, 0, '', null]) test(`${name}: next getter cancellation drains the acquired receiver (${JSON.stringify(reason)})`, async () => {
    const caller = new AbortController();
    const entered = deferred(), released = deferred();
    let nextCalls = 0, returns = 0, settled = false;
    const iterator = {
      get next() { caller.abort(reason); return async function () { nextCalls++; return { done: true as const, value: undefined }; }; },
      async return() { assert.equal(this, iterator); returns++; entered.resolve(); await released.promise; return { done: true as const, value: undefined }; },
    };
    const execution = run({ signal: caller.signal, stdin: { [Symbol.asyncIterator]() { return iterator; } } });
    void execution.then(() => { settled = true; }, () => { settled = true; });
    try {
      await entered.promise;
      await setImmediate();
      assert.equal(nextCalls, 0); assert.equal(returns, 1); assert.equal(settled, false);
      released.resolve();
      await assert.rejects(execution, error => Object.is(error, reason));
    } finally { released.resolve(); await execution.catch(() => {}); }
  });

  for (const capability of ['createAnonymous', 'write', 'publish']) test(`${name}: missing ${capability} refuses publication without staging`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, '/in', Buffer.from('A\r\n'));
    const fs = view(memory, { [capability]: undefined });
    const result = await run({ args: ['in'], fs });
    assert.equal(result.exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(memory, '/in')).toString(), 'A\r\n');
    assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['in']);
  });

  test(`${name}: failed publication preserves destination and releases anonymous stage`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, '/in', Buffer.from('A\r\n'));
    const failure = new Error('bounded rename failure');
    const fs = view(memory, { publish: async () => { throw failure; } });
    await assert.rejects(run({ args: ['in'], fs }), error => error === failure);
    assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['in']);
    assert.equal(Buffer.from(await readFuseFile(memory, '/in')).toString(), 'A\r\n');
  });

  test(`${name}: anonymous staging never exposes a cleanup pathname`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, '/in', Buffer.from('A\r\n'));
    const failure = new Error('bounded staging write failure');
    const fs = view(memory, { write: async () => {
      assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['in']);
      await writeFuseFile(memory, '/.line-ending-1', Buffer.from('foreign'));
      throw failure;
    } });
    await assert.rejects(run({ args: ['in'], fs }), error => error === failure);
    assert.equal(Buffer.from(await readFuseFile(memory, '/.line-ending-1')).toString(), 'foreign');
    assert.equal(Buffer.from(await readFuseFile(memory, '/in')).toString(), 'A\r\n');
  });

  test(`${name}: input path replacement before publication is not overwritten`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, '/in', Buffer.from('A\r\n'));
    let replaced = false;
    const fs = view(memory, { read: async (...args: Parameters<NonNullable<FuseFileSystem['read']>>) => {
      const bytes = await memory.read(...args);
      if (!replaced) { replaced = true; await removeFusePath(memory, '/in'); await writeFuseFile(memory, '/in', Buffer.from('foreign')); }
      return bytes;
    } });
    assert.deepEqual(await run({ args: ['in'], fs }), {
      exitCode: 2, stdout: '',
      stderr: `${name}: in: Resource temporarily unavailable\n${name}: problems converting file in\n`,
    });
    assert.equal(Buffer.from(await readFuseFile(memory, '/in')).toString(), 'foreign');
    assert.deepEqual((await readFuseDirectory(memory, '/')).map(entry => new TextDecoder().decode(entry.name)), ['in']);
  });
}


test('synchronous line endings defer non-ascii modes before file acquisition', () => {
  for (const command of ['dos2unix', 'unix2dos'] as const) {
    for (const args of [['-c', 'mac'], ['-cmac'], ['--convmode=mac'], ['--convmode', '7bit']]) {
      assert.equal(evalSyncLineEndings(command, Uint8Array.of(65, 13), [...args, '-q', '/input'],
        () => assert.fail('fallback must not read files'),
        () => assert.fail('fallback must not publish files')), undefined);
    }
  }
});
