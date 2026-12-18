import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { FsError } from 'safe-bash-contracts/errors';
import { createDiff3Command, diff3 } from './command.js';
import { Diff3Error } from './contracts.js';
import { controls } from './fixtures.js';

const encode = (s: string): Uint8Array => new TextEncoder().encode(s);
async function fixture(args = ['-m', 'ours', 'base', 'theirs']) {
  const files: Record<string, Uint8Array> = { '/vfs/ours': encode('a\nours\nz\n'), '/vfs/base': encode('a\nbase\nz\n'), '/vfs/theirs': encode('a\ntheirs\nz\n') };
  const stdout: number[] = [], stderr: number[] = [], cleanups: (() => void | Promise<void>)[] = [];
  const controller = new AbortController(), carrier = createCommandArguments(args);
  let reads = 0, returns = 0;
  const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/vfs/directory',{recursive:true});
  for(const [path,bytes] of Object.entries(files))await writeFuseFile(memory, path,bytes);
  await symlinkFusePath(memory, '/vfs/ours','/vfs/alias');
  const core={...memory},open=core.open,read=core.read,release=core.release;
  core.open=async(...args)=>{assert.ok(cleanups.length);reads++;return open(...args);};
  core.read=(ino,fh,offset,size,options)=>read(ino,fh,offset,Math.min(size,1),options);
  core.release=async(...args)=>{returns++;await release(...args);};
  const context = {
    command: 'diff3', args: carrier.args, argumentValues: carrier, cwd: '/vfs', env: {}, signal: controller.signal,
    stdin: { [Symbol.asyncIterator]() { reads++; return { async next() { return { done: true as const, value: undefined }; }, async return() { returns++; return { done: true as const, value: undefined }; } }; } },
    stdout: { async write(bytes: Uint8Array) { stdout.push(...bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(...bytes); } },
    registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); },
    fs: core,

  } as unknown as CommandContext;
  return { memory, context, controller, stdout, stderr, files, cleanups, reads: () => reads, returns: () => returns };
}
test('GNU 3.12 overlap scripts and merges preserve literal X in CLI and SDK', async () => {
  for (const id of ['conflict/7', 'conflict/8', 'conflict/14', 'conflict/15', 'option/23']) {
    const control = controls.find(control => control.id === id)!;
    for (const sdk of [false, true]) {
      const f = await fixture([...control.args, ...control.operands]);
      const result = sdk
        ? await diff3(f.context, { files: control.operands, selector: control.args.includes('-x') ? 'x' : 'X', merge: control.args.includes('-m'), ...(id === 'option/23' ? { labels: ['O'] } : {}) })
        : await createDiff3Command().execute(f.context);
      assert.equal(result.exitCode, control.status, `${id}: status`);
      assert.deepEqual(f.stdout, Array.from(encode(control.stdout)), `${id}: stdout`);
      if (control.status === 2) {
        assert.equal(f.reads(), 0);
        assert.ok(new TextDecoder().decode(Uint8Array.from(f.stderr)).includes('Labels require a flagging mode'));
      } else {
        assert.deepEqual(f.stderr, Array.from(encode(control.stderr)), `${id}: stderr`);
        assert.equal(f.returns(), f.reads());
      }
      for (const [path, expected] of Object.entries(f.files)) {
        assert.deepEqual(await readFuseFile(f.memory, path), expected);
      }
      await Promise.all(f.cleanups.map(cleanup => cleanup()));
    }
  }
});
test('CLI and SDK use the same modes and VFS aliases without modifying inputs', async () => {
  const cli = await fixture(['-mE', 'alias', 'base', 'theirs']), sdk = await fixture();
  const before = sdk.files['/vfs/ours']!.slice();
  const a = await createDiff3Command().execute(cli.context);
  const b = await diff3(sdk.context, { files: ['alias', 'base', 'theirs'], merge: true, selector: 'E' });
  assert.equal(a.exitCode, 1); assert.equal(b.exitCode, 1); assert.deepEqual(cli.stdout, sdk.stdout);
  assert.equal(b.accounting.inputBytes, 29); assert.equal(b.accounting.retainedBytes, 0);
  assert.deepEqual(sdk.files['/vfs/ours'], before);
  await Promise.all([...cli.cleanups, ...sdk.cleanups].map(cleanup => cleanup()));
});
test('one stdin in every position is spooled once; multiple stdin and options fail before I/O', async () => {
  for (let index = 0; index < 3; index++) {
    const paths = ['ours', 'base', 'theirs']; paths[index] = '-';
    const f = await fixture(['-m', ...paths]); let consumed = 0;
    const context = { ...f.context, stdin: (async function* () { consumed++; yield f.files[`/vfs/${['ours', 'base', 'theirs'][index]}`]!; })() };
    assert.equal((await createDiff3Command().execute(context)).exitCode, 1); assert.equal(consumed, 1);
    assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)).includes('<<<<<<<'), true);
  }
  for (const args of [['-m', '-', '-', 'theirs'], ['--diff-program=x', 'ours', 'base', 'theirs'], ['-i', '-m', 'ours', 'base', 'theirs']]) {
    const f = await fixture(args); assert.equal((await createDiff3Command().execute(f.context)).exitCode, 2); assert.equal(f.reads(), 0); assert.equal(f.stdout.length, 0);
  }
});

test('identical inputs preserve reports, scripts, merge bytes and stdin in every position', async () => {
  for (const text of ['', 'same\n', 'same\r\nlast', 'binary\0\nlast']) {
    for (const args of [[], ['-i'], ['-m'], ['-m', '--strip-trailing-cr'], ['-e'], ['-ei'], ['-A'], ['-Ei'], ['-3'], ['-x'], ['-Xi']]) {
      const f = await fixture();
      const bytes = encode(text);
      for (const path of Object.keys(f.files)) await writeFuseFile(f.memory, path, bytes);
      const paths = ['ours', 'base', 'theirs'];
      const stdinIndex = args.includes('-m') ? 0 : args.length === 0 ? 1 : 2;
      paths[stdinIndex] = '-';
      let consumed = 0;
      const carrier = createCommandArguments([...args, ...paths]);
      const context = { ...f.context, args: carrier.args, argumentValues: carrier,
        stdin: (async function* () { consumed++; yield bytes; })() };
      const result = await createDiff3Command().execute(context);
      assert.equal(result.exitCode, 0, `${text}: ${args}`);
      const expected = args.includes('-m') ? text : args.some(arg => arg.endsWith('i') && arg !== '-i') ? 'w\nq\n' : '';
      assert.deepEqual(f.stdout, Array.from(encode(expected)));
      assert.deepEqual(f.stderr, []);
      assert.equal(consumed, 1);
      assert.equal(f.returns(), f.reads());
    }
  }
});

test('identical merge and write-quit output limits include the exact final byte', async () => {
  for (const merge of [false, true]) {
    const text = 'same\r\nlast';
    const expected = merge ? text : 'w\nq\n';
    for (const outputBytes of [encode(expected).length - 1, encode(expected).length]) {
      const f = await fixture();
      for (const path of Object.keys(f.files)) await writeFuseFile(f.memory, path, encode(text));
      const result = await diff3(f.context, { files: ['ours', 'base', 'theirs'], selector: 'e', merge,
        writeQuit: !merge, stripTrailingCR: true, limits: { outputBytes } });
      assert.equal(result.exitCode, outputBytes === encode(expected).length ? 0 : 2);
      assert.deepEqual(f.stdout, outputBytes === encode(expected).length ? Array.from(encode(expected)) : []);
      assert.equal(result.accounting.retainedBytes, 0);
    }
  }
});

test('different final bytes still align and unequal binary inputs still fail', async () => {
  for (const binary of [false, true]) for (const changed of ['base', 'theirs']) {
    const f = await fixture();
    const prefix = binary ? 'binary\0\n' : 'same\n';
    for (const path of Object.keys(f.files)) await writeFuseFile(f.memory, path, encode(prefix + 'x'));
    await writeFuseFile(f.memory, `/vfs/${changed}`, encode(prefix + 'y'));
    const result = await diff3(f.context, { files: ['ours', 'base', 'theirs'], merge: true });
    if (binary) {
      assert.equal(result.exitCode, 2);
      assert.equal(result.error?.code, 'BINARY');
      assert.deepEqual(f.stdout, []);
    } else {
      assert.equal(result.exitCode, changed === 'base' ? 1 : 0);
      assert.ok(new TextDecoder().decode(Uint8Array.from(f.stdout)).includes('y'));
    }
  }
});
test('SDK rejects invalid empty selector and information values before I/O', async () => {
  for (const invalid of [{ selector: '' }, { information: '' }]) {
    const f = await fixture();
    const result = await diff3(f.context, { files: ['ours', 'base', 'theirs'], ...invalid } as never);
    assert.equal(result.exitCode, 2);
    assert.equal(f.reads(), 0);
    assert.equal(f.stdout.length, 0);
  }
});
test('CLI and SDK reject unpaired surrogate metadata before I/O and retain valid pairs', async () => {
  for (const value of ['\ud800', '\udc00', 'x\ud800y', '\ud800\ud800']) {
    for (const label of [false, true]) {
      const files = [label ? 'ours' : value, 'base', 'theirs'];
      const cli = await fixture(['-m', ...(label ? ['-L', value] : []), ...files]), sdk = await fixture();
      const a = await createDiff3Command().execute(cli.context);
      const b = await diff3(sdk.context, { files, merge: true, ...(label ? { labels: [value] } : {}) });
      assert.equal(a.exitCode, 2); assert.equal(b.exitCode, 2);
      assert.equal(cli.reads(), 0); assert.equal(sdk.reads(), 0);
      assert.deepEqual(cli.stderr, sdk.stderr);
    }
  }
  const cli = await fixture(['-mL\ud83d\ude00', 'ours', 'base', 'theirs']), sdk = await fixture();
  assert.equal((await createDiff3Command().execute(cli.context)).exitCode, 1);
  assert.equal((await diff3(sdk.context, { files: ['ours', 'base', 'theirs'], merge: true, labels: ['\ud83d\ude00'] })).exitCode, 1);
  assert.deepEqual(cli.stdout, sdk.stdout);
});
test('directory, spool and output quota failures return 2 without publishing stdout', async () => {
  for (const [args, limits] of [[['-m', 'directory', 'base', 'theirs'], {}], [['-m', 'ours', 'base', 'theirs'], { inputBytes: 1 }], [['-m', 'ours', 'base', 'theirs'], { outputBytes: 32 }], [['-m', 'ours', 'base', 'theirs'], { retainedBytes: 256 }]] as const) {
    const f = await fixture([...args]); assert.equal((await createDiff3Command({ limits }).execute(f.context)).exitCode, 2); assert.equal(f.stdout.length, 0);
    await Promise.all(f.cleanups.map(cleanup => cleanup()));
  }
});
test('pre-abort preserves falsey reasons and performs no I/O', async () => {
  const f = await fixture(); f.controller.abort(0);
  await assert.rejects(Promise.resolve(createDiff3Command().execute(f.context)), (reason: unknown) => reason === 0); assert.equal(f.reads(), 0); assert.equal(f.stdout.length, 0);
});
test('cancellation during read returns iterator and releases owned spool', async () => {
  const f = await fixture(['-m', '-', 'base', 'theirs']); let closed = 0;
  const context = { ...f.context, stdin: { [Symbol.asyncIterator]() { return {
    async next() { f.controller.abort(false); return { done: false as const, value: encode('x') }; },
    async return() { closed++; return { done: true as const, value: undefined }; }
  }; } } };
  await assert.rejects(Promise.resolve(createDiff3Command().execute(context)), (reason: unknown) => reason === false); assert.equal(closed, 1);
  await Promise.all(f.cleanups.map(cleanup => cleanup())); assert.equal(f.stdout.length, 0);
});
test('SDK snapshots operands before yielding and cross-realm bytes remain bytes', async () => {
  const f = await fixture(); const files = ['ours', 'base', 'theirs'];
  await writeFuseFile(f.memory, '/vfs/ours',Uint8Array.of(255,10));
  const read=f.context.fs.read;f.context.fs.read=async(...args)=>runInNewContext('Uint8Array.from(bytes)',{bytes:await read(...args)}) as Uint8Array;
  const pending = diff3(f.context, { files, merge: true }); files[0] = 'missing';
  assert.equal((await pending).exitCode, 1); assert.ok(f.stdout.includes(255));
});
test('sink errors preserve canonical identity, without another write', async () => {
  const f = await fixture(), failure = new FsError('EPIPE', { syscall: 'write' });
  let writes = 0;
  const context = { ...f.context, stdout: { async write() { writes++; throw failure; } } };
  await assert.rejects(Promise.resolve(createDiff3Command().execute(context)), reason => reason === failure);
  assert.equal(writes, 1); assert.equal(f.stderr.length, 0);
});
test('late VFS resolution is drained by invocation cleanup after cancellation', async () => {
  const f = await fixture(); let resolve!: (bytes: Uint8Array) => void, started!: () => void;
  const admitted = new Promise<void>(done => { started = done; });
  f.context.fs.read=async(...args)=>{assert.ok(args[4]?.signal);started();return new Promise<Uint8Array>(done=>{resolve=done;});};
  const context=f.context;

  const pending = Promise.resolve(createDiff3Command().execute(context));
  await admitted; f.controller.abort('cancelled');
  let settled = false; void pending.then(() => { settled = true; }, () => { settled = true; });
  await Promise.resolve(); await Promise.resolve(); assert.equal(settled, false);
  resolve(encode('late\n'));
  await assert.rejects(pending, reason => reason === 'cancelled');
  await Promise.all(f.cleanups.map(cleanup => cleanup())); assert.equal(f.stdout.length, 0);
});
test('SDK limits are snapshotted; owned writes drain on cancellation', async () => {
  const f = await fixture(), consumer = new AbortController(); let finish!: () => void, began!: () => void;
  const started = new Promise<void>(done => { began = done; });
  const limits = { inputBytes: 1000 };
  const context = { ...f.context, stdout: { async write() { throw new Error('Owned route required'); }, ownedOutput: {
    consumerClosed: consumer.signal, async write() { began(); await new Promise<void>(done => { finish = done; }); }
  } } };
  const pending = diff3(context, { files: ['ours', 'base', 'theirs'], merge: true, limits }); limits.inputBytes = 0;
  await started; f.controller.abort(null); finish();
  await assert.rejects(pending, reason => reason === null);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
});
test('exhausted diagnostic budgets still report status 2 and an SDK error', async () => {
  const f = await fixture();
  const result = await diff3(f.context, { files: ['ours', 'base', 'theirs'], merge: true, limits: { work: 0, outputBytes: 0, retainedBytes: 0 } });
  assert.equal(result.exitCode, 2); assert.ok(result.error); assert.equal(result.accounting.outputBytes, 0); assert.equal(result.accounting.work, 0);
  assert.equal(f.reads(), 0); assert.equal(f.stdout.length, 0); assert.equal(f.stderr.length, 0);
});
test('cleanup registration can close admission synchronously before the task begins', async () => {
  const f = await fixture(); let closed: Promise<void> | undefined;
  const context = { ...f.context, registerCleanup(cleanup: () => void | Promise<void>) { closed = Promise.resolve(cleanup()); } };
  const pending = Promise.resolve(createDiff3Command().execute(context));
  await assert.rejects(pending, (error: unknown) => error instanceof Error && error.message === 'Diff3 invocation closed');
  await closed; assert.equal(f.reads(), 0);
});
test('empty input chunks yield to queued cancellation before draining stdin', async () => {
  const f = await fixture(['-', 'base', 'theirs']);
  const empty = new Uint8Array(), reason = new Error('cancel empty input');
  await writeFuseFile(f.memory, '/vfs/base', empty);
  await writeFuseFile(f.memory, '/vfs/theirs', empty);
  let pulls = 0, closed = 0;
  const context = { ...f.context, stdin: { [Symbol.asyncIterator]() {
    setImmediate(() => f.controller.abort(reason));
    return {
      async next() { return ++pulls <= 4097 ? { done: false as const, value: empty } : { done: true as const, value: undefined }; },
      async return() { closed++; return { done: true as const, value: undefined }; }
    };
  } } };
  await assert.rejects(diff3(context, { files: ['-', 'base', 'theirs'] }), error => error === reason);
  assert.ok(pulls > 0 && pulls < 4097, `drained ${pulls} chunks before cancellation`);
  assert.equal(closed, 1);
  assert.deepEqual(f.stdout, []);
  assert.deepEqual(f.stderr, []);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
  assert.equal(closed, 1);
});
test('empty stream chunks consume work without retaining spool fragments', async () => {
  const f = await fixture(['ours', 'base', 'theirs']);
  await writeFuseFile(f.memory, '/vfs/base',new Uint8Array());await writeFuseFile(f.memory, '/vfs/theirs',new Uint8Array());
  const empty = new Uint8Array();
  const context={...f.context,stdin:(async function*(){for(let i=0;i<4097;i++)yield empty;})()};
  const result = await diff3(context, { files: ['-', 'base', 'theirs'], limits: { graphCells: 40, work: 10000, retainedBytes: 2000 } });
  assert.equal(result.exitCode, 0); assert.equal(result.accounting.inputBytes, 0); assert.equal(result.accounting.retainedBytes, 0); assert.ok(result.accounting.work >= 4097);
});
test('external diagnostic text cannot inject terminal controls', async () => {
  const f = await fixture(), error = new Diff3Error('STATE', 'path \u001b[31m\nforged');
  f.context.fs.read=async()=>{throw error;};
  const context=f.context;
  const result = await diff3(context, { files: ['ours', 'base', 'theirs'] });
  assert.equal(result.exitCode, 2); assert.equal(result.error, error);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stderr)), 'diff3: path \\u001b[31m\\u000aforged\n');
});

test('reused core buffers are copied before advancing', async () => {
  const f = await fixture();
  const read=f.context.fs.read,storage=new Uint8Array(1);
  f.context.fs.read=async(...args)=>{const bytes=await read(...args);if(!bytes.byteLength){storage.fill(0);return bytes;}storage[0]=bytes[0]!;return storage;};
  const context=f.context;
  const result = await createDiff3Command().execute(context);
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(Uint8Array.from(f.stdout)), 'a\n<<<<<<< ours\nours\n||||||| base\nbase\n=======\ntheirs\n>>>>>>> theirs\nz\n');
  assert.equal((result as Awaited<ReturnType<typeof diff3>>).accounting.inputBytes, 29);
});

test('fragment and empty-chunk work quotas close hostile producers exactly once', async () => {
  for (const empty of [false, true]) {
    const f = await fixture(['-m', '-', 'base', 'theirs']); let closed = 0, nexts = 0;
    const context = { ...f.context, stdin: { [Symbol.asyncIterator]() { return {
      async next() { nexts++; return { done: false as const, value: empty ? new Uint8Array() : Uint8Array.of(97) }; },
      async return() { closed++; return { done: true as const, value: undefined }; }
    }; } } };
    const result = await diff3(context, { files: ['-', 'base', 'theirs'], merge: true, limits: { graphCells: 16, work: 1000 } });
    assert.equal(result.exitCode, 2); assert.equal(result.error?.code, 'LIMIT');
    assert.equal(result.accounting.retainedBytes, 0); assert.equal(f.stdout.length, 0);
    assert.equal(closed, 1); assert.ok(nexts < 1001);
    await Promise.all(f.cleanups.flatMap(cleanup => [cleanup(), cleanup()]));
    assert.equal(closed, 1);
  }
});

test('token rejection stops stdin and publishes no stdout after earlier operands', async () => {
  const f = await fixture();
  let pulls = 0, retired = 0;
  const context = { ...f.context, stdin: { async *[Symbol.asyncIterator]() {
    try { for (let i = 0; i < 8; i++) { pulls++; yield encode('extra\n'); } }
    finally { retired++; }
  } } };
  const result = await diff3(context, { files: ['ours', 'base', '-'], merge: true, limits: { tokens: 6 } });
  assert.equal(result.exitCode, 2);
  assert.ok(result.error instanceof Diff3Error);
  assert.equal(result.error.resource, 'tokens');
  assert.equal(pulls, 1);
  assert.equal(retired, 1);
  assert.deepEqual(f.stdout, []);
  assert.equal(result.accounting.tokens, 0);
  assert.equal(result.accounting.retainedBytes, 0);
  assert.equal(f.returns(), f.reads());
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
  assert.equal(retired, 1);
});

test('read failure and failing iterator cleanup are both preserved', async () => {
  const f = await fixture(), readFailure = new FsError('EIO'), closeFailure = new Error('close failed');
  let closed = 0;
  const context = { ...f.context, stdin: { [Symbol.asyncIterator]() { return {
    async next(): Promise<IteratorResult<Uint8Array>> { throw readFailure; },
    async return(): Promise<IteratorResult<Uint8Array>> { closed++; throw closeFailure; }
  }; } } };
  await assert.rejects(diff3(context, { files: ['-', 'base', 'theirs'] }), error => {
    assert.ok(error instanceof AggregateError);
    assert.ok(error.errors.includes(readFailure)); assert.ok(error.errors.includes(closeFailure)); return true;
  });
  assert.equal(closed, 1); assert.equal(f.stdout.length, 0); assert.equal(f.stderr.length, 0);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
});

test('a sink may publish a prefix before failing; cleanup provides no rollback', async () => {
  const f = await fixture(), failure = new FsError('ENOSPC'); let writes = 0;
  const context = { ...f.context, stdout: { async write(bytes: Uint8Array) {
    writes++; f.stdout.push(...bytes.subarray(0, 5)); throw failure;
  } } };
  await assert.rejects(diff3(context, { files: ['ours', 'base', 'theirs'], merge: true }), reason => reason === failure);
  assert.equal(writes, 1); assert.deepEqual(f.stdout, Array.from(encode('a\n<<<'))); assert.equal(f.stderr.length, 0);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
});

test('cancellation during SDK metadata admission closes the invocation before VFS reads', async () => {
  const f = await fixture(), labels = ['label'];
  Object.defineProperty(labels, '0', { get() { f.controller.abort(false); return 'label'; } });
  await assert.rejects(diff3(f.context, { files: ['ours', 'base', 'theirs'], merge: true, labels }), reason => reason === false);
  assert.equal(f.reads(), 0); assert.equal(f.stdout.length, 0); assert.equal(f.stderr.length, 0);
  await Promise.all(f.cleanups.map(cleanup => cleanup()));
});
