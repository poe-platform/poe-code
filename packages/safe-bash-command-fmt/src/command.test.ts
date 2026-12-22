import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { BytePath } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import type { FuseFileHandle, FuseInode } from '@poe-code/safe-fs/runtime-core';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/fs/memory';
import test from 'node:test';
import { commandRuntimeIdentity, createCommandArguments, type CommandContext } from 'safe-bash-contracts/command';
import { shellValueFromBytes } from 'safe-bash-contracts/value';
import { fmt, fmtCommand } from './index.js';
import { FmtError } from './contracts.js';
import { FsError } from 'safe-bash-contracts/errors';

const encoder = new TextEncoder();
function fixture(args: (string | Uint8Array)[], input: string) {
  const carrier = createCommandArguments(args.map(value => typeof value === 'string' ? value : shellValueFromBytes(value)));
  const stdout: number[] = [], stderr: number[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  let returned = 0;
  let acquired = 0;
  const context = {
    command: 'fmt', args: carrier.args, argumentValues: carrier, cwd: '/', env: {},
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() {
      assert.ok(cleanups.length, 'cleanup precedes input acquisition');
      acquired++;
      let done = false;
      return { async next() { if (done) return { done: true, value: undefined }; done = true; return { done: false, value: encoder.encode(input) }; }, async return() { returned++; return { done: true, value: undefined }; } };
    } },
    stdout: { async write(bytes: Uint8Array) { await Promise.resolve(); stdout.push(...bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(...bytes); } },
    registerCleanup(cleanup: () => Promise<void>) { cleanups.push(cleanup); },
    fs: createMemoryFuseFileSystem(),
  } as unknown as CommandContext;
  return { context, stdout, stderr, cleanups, acquired: () => acquired, returned: () => returned };
}
test('CLI and SDK share the parser, exact 9.10 bytes and awaited writes', async () => {
  assert.equal(fmtCommand().runtimeIdentity, commandRuntimeIdentity);
  const cli = fixture(['-w8'], 'aa bb cc dd ee');
  const sdk = fixture([], 'aa bb cc dd ee');
  assert.equal((await fmtCommand().execute(cli.context)).exitCode, 0);
  assert.equal((await fmt(sdk.context, { arguments: [encoder.encode('-w8')] })).exitCode, 0);
  assert.deepEqual(cli.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
  assert.deepEqual(cli.stdout, sdk.stdout); assert.deepEqual(cli.stderr, []);
  await Promise.all(cli.cleanups.map(cleanup => cleanup()));
});
test('CLI and SDK read byte filenames without selecting their decoded replacement', async () => {
  // The byte-path contract preserves Unix names; formatting matches the recorded
  // -w8 case above, independently of the filename's encoding.
  const names = [Uint8Array.of(102, 255), encoder.encode('é'), encoder.encode('\ufefffile')];
  for (const [index, name] of names.entries()) {
    const run = fixture(['-w8', name], 'unused');
    await mkdirFusePath(run.context.fs, '/work');
    const path = new BytePath(Uint8Array.from([...encoder.encode('/work/'), ...name]));
    const input = encoder.encode('aa bb cc dd ee');
    await writeFuseFile(run.context.fs, index === 0 ? '/work/raw' : path, input);
    // The memory backend stores UTF-8 names. Expose a byte-named inode through
    // the native lookup contract while retaining its real open/read/release.
    const lookup = run.context.fs.lookup.bind(run.context.fs);
    run.context.fs.lookup = (parent, name, options) => lookup(parent,
      name.length === 2 && name[0] === 102 && name[1] === 255 ? encoder.encode('raw') : name, options);
    assert.deepEqual(await readFuseFile(run.context.fs, path), input);
    if (index === 0) await writeFuseFile(run.context.fs, '/work/f�', encoder.encode('wrong file'));
    const release = run.context.fs.release.bind(run.context.fs);
    let releases = 0;
    run.context.fs.release = async (...args) => { releases++; await release(...args); };
    const context = { ...run.context, cwd: '/work' };
    assert.equal((await fmtCommand().execute(context)).exitCode, 0);
    assert.deepEqual(run.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
    assert.deepEqual(run.stderr, []);
    assert.equal(releases, 1);
    await run.cleanups[0]!();
    assert.equal(releases, 1);
    assert.deepEqual(await readFuseFile(context.fs, path), input);
    if (index === 0) {
      run.stdout.length = 0;
      assert.equal((await fmt(context, { arguments: [encoder.encode('-w8'), path.bytes()] })).exitCode, 0);
      assert.deepEqual(run.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
      assert.deepEqual(run.stderr, []);
    }
  }
});
test('missing byte filenames keep their byte-quoted diagnostic and continue to the next file', async () => {
  const run = fixture([Uint8Array.of(102, 255), 'present'], 'unused');
  await writeFuseFile(run.context.fs, '/f�', encoder.encode('wrong file'));
  await writeFuseFile(run.context.fs, '/present', encoder.encode('neighbor'));
  const lookup = run.context.fs.lookup.bind(run.context.fs);
  run.context.fs.lookup = (parent, name, options) => lookup(parent,
    name.length === 2 && name[0] === 102 && name[1] === 255 ? encoder.encode('absent') : name, options);
  assert.equal((await fmtCommand().execute(run.context)).exitCode, 1);
  assert.deepEqual(run.stdout, [...encoder.encode('neighbor\n')]);
  assert.deepEqual(run.stderr, [...encoder.encode("fmt: cannot open 'f'$'\\377' for reading: No such file or directory\n")]);
});
test('released goal range errors match CLI and SDK without acquiring input', async () => {
  for (const args of [['-g76'], ['-g20', '-w10'], ['-w10', '-g20']]) {
    for (const sdk of [false, true]) {
      const run = fixture(sdk ? [] : args, 'unused');
      let acquired = false;
      const context = { ...run.context, stdin: {
        [Symbol.asyncIterator]() { acquired = true; throw new Error('invalid goal acquired input'); },
      } };
      const result = sdk ? await fmt(context, { arguments: args.map(arg => encoder.encode(arg)) })
        : await fmtCommand().execute(context);
      assert.equal(result.exitCode, 1);
      assert.equal(acquired, false);
      assert.deepEqual(run.stdout, []);
      const value = args.includes('-g76') ? '76' : '20';
      assert.deepEqual(run.stderr, [...encoder.encode(`fmt: invalid width: '${value}': Value too large for defined data type\n`)]);
      await run.cleanups[0]!();
    }
  }
});
test('failed output retires the producer once and repeated cleanup shares completion', async () => {
  const run = fixture([], 'x'.repeat(5001));
  const failure = new Error('sink failed');
  const context = { ...run.context, stdout: { async write() { throw failure; } } };
  const result = await fmtCommand().execute(context);
  assert.equal(result.exitCode, 1);
  assert.equal(run.returned(), 1);
  const first = run.cleanups[0]!(); const second = run.cleanups[0]!();
  assert.equal(first, second); await first;
  assert.equal(run.returned(), 1);
});
test('closed output rejects with the original EPIPE without diagnostics or retries', async () => {
  for (const args of [[], ['--help'], ['--version']]) {
    for (const retainedBytes of [16384, Infinity]) {
      const run = fixture(args, 'x'.repeat(5001));
      const failure = new FsError('EPIPE');
      let writes = 0;
      const context = { ...run.context, stdout: { async write() { writes++; throw failure; } } };
      await assert.rejects(fmt(context, { limits: { retainedBytes } }), error => error === failure);
      assert.equal(writes, 1);
      assert.deepEqual(run.stderr, []);
      assert.equal(run.returned(), args.length ? 0 : 1);
      await run.cleanups[0]!();
      assert.equal(run.returned(), args.length ? 0 : 1);
    }
  }
});
test('information output admits its encoded extent before allocation or publication', async t => {
  for (const option of ['--help', '--version']) {
    const baseline = fixture([option], 'unused');
    assert.equal((await fmt(baseline.context)).exitCode, 0);
    const expected = Uint8Array.from(baseline.stdout);
    const information = new TextDecoder().decode(expected);
    assert.ok(expected.length > 0);
    for (const outputBytes of [0, expected.length - 1, expected.length, undefined, Infinity]) {
      const run = fixture([option, '-', 'file'], 'unused');
      let lookups = 0, writes = 0, allocations = 0;
      run.context.fs.lookup = async () => { lookups++; throw new Error('information acquired a file'); };
      const encode = TextEncoder.prototype.encode;
      const encoding = t.mock.method(TextEncoder.prototype, 'encode', function (this: TextEncoder, text?: string) {
        if (text === information) allocations++;
        return encode.call(this, text);
      });
      const context = { ...run.context, stdout: { async write(bytes: Uint8Array) {
        writes++;
        await new Promise<void>(resolve => setImmediate(resolve));
        run.stdout.push(...bytes);
      } } };
      const result = await fmtCommand({ limits: outputBytes === undefined ? {} : { outputBytes } }).execute(context);
      encoding.mock.restore();
      const admitted = outputBytes === undefined || outputBytes >= expected.length;
      assert.equal(result.exitCode, admitted ? 0 : 1, `${option}: ${outputBytes}`);
      assert.deepEqual(run.stdout, admitted ? [...expected] : []);
      assert.ok(run.stdout.length <= (outputBytes ?? Infinity));
      assert.equal(writes, admitted ? 1 : 0);
      assert.equal(allocations, admitted ? 1 : 0);
      assert.deepEqual(run.stderr, admitted ? [] : [...encoder.encode('fmt: output limit exceeded\n')]);
      assert.equal(run.acquired(), 0);
      assert.equal(lookups, 0);
      await run.cleanups[0]!();
      assert.equal(writes, admitted ? 1 : 0);
    }
  }
});
test('closed output releases a retained named file before rejecting', async () => {
  const run = fixture(['file'], '');
  const input = encoder.encode('one two three four five\n'.repeat(1000));
  await writeFuseFile(run.context.fs, '/file', input);
  const release = run.context.fs.release.bind(run.context.fs);
  let releases = 0;
  run.context.fs.release = async (...args) => { releases++; await release(...args); };
  const failure = new FsError('EPIPE');
  const context = { ...run.context, stdout: { async write() { throw failure; } } };
  await assert.rejects(fmtCommand().execute(context) as Promise<unknown>, error => error === failure);
  assert.equal(releases, 1);
  assert.deepEqual(run.stderr, []);
  await run.cleanups[0]!();
  assert.equal(releases, 1);
});
test('named-file read errors still report failure and release their handle', async () => {
  for (const code of ['EIO', 'EPIPE'] as const) {
    const run = fixture(['file'], '');
    const failure = new FsError(code);
    const fs = await retainedFixture(async () => { throw failure; });
    const release = fs.release.bind(fs);
    let releases = 0;
    fs.release = async (...args) => { releases++; await release(...args); };
    assert.equal((await fmt({ ...run.context, fs })).exitCode, 1);
    assert.equal(releases, 1);
    assert.deepEqual(run.stdout, []);
    assert.equal(new TextDecoder().decode(Uint8Array.from(run.stderr)), code === 'EIO'
      ? "fmt: error reading 'file': Input/output error\n" : `fmt: ${failure.message}\n`);
    await run.cleanups[0]!();
    assert.equal(releases, 1);
  }
});
test('output exhaustion publishes the already admitted prefix', async () => {
  const run = fixture(['-w20'], 'A'.repeat(10001) + ' end');
  assert.equal((await fmt(run.context, { limits: { outputBytes: 1500 } })).exitCode, 1);
  assert.ok(run.stdout.length > 0 && run.stdout.length <= 1500);
  assert.ok(run.stdout.every(byte => byte === 65));
  assert.match(new TextDecoder().decode(Uint8Array.from(run.stderr)), /limit exceeded/);
});
test('a failing prefix flush preserves both failures and does not retry the sink', async () => {
  const run = fixture(['-w20'], 'A'.repeat(10001) + ' end');
  const failure = new Error('prefix sink failed');
  let writes = 0;
  let reported: unknown;
  const context = { ...run.context,
    stdout: { async write() { writes++; throw failure; } },
    onInternalError(error: unknown) { reported = error; },
  };
  assert.equal((await fmt(context, { limits: { outputBytes: 1500 } })).exitCode, 1);
  assert.equal(writes, 1);
  assert.ok(reported instanceof AggregateError);
  assert.match(reported.errors[0].message, /limit exceeded/);
  assert.equal(reported.errors[1], failure);
});
test('batched output remains owned by a sink after later writes', async () => {
  const input = ['a', 'b', 'c'].map(letter => letter.repeat(6000) + '\n').join('');
  const run = fixture(['-s'], input);
  const retained: Uint8Array[] = [], snapshots: Uint8Array[] = [];
  const context = { ...run.context, stdout: { async write(bytes: Uint8Array) {
    retained.push(bytes);
    snapshots.push(bytes.slice());
    await Promise.resolve();
  } } };
  assert.equal((await fmt(context)).exitCode, 0);
  assert.ok(retained.length > 1);
  assert.ok(retained.every((bytes, index) => bytes.every((byte, offset) => byte === snapshots[index]![offset])), 'earlier sink chunks remain unchanged');
  assert.deepEqual(retained.flatMap(bytes => [...bytes]), [...encoder.encode(input)]);
});
for (const size of [1024, 4096]) {
  for (const retainedBytes of [Infinity, 32768]) {
    test(`retaining ${size}-byte writes preserves ownership and flushes with retention ${retainedBytes}`, async () => {
      const chunks = ['a', 'b', 'c', 'd'].map(letter => encoder.encode(letter.repeat(size - 1) + '\n'));
      const run = fixture(['-s'], '');
      const retained: Uint8Array[] = [];
      const writesBeforeInput: number[] = [];
      const context = { ...run.context,
        stdin: (async function* () {
          for (const chunk of chunks) {
            writesBeforeInput.push(retained.length);
            yield chunk;
          }
          writesBeforeInput.push(retained.length);
        })(),
        stdout: { async write(bytes: Uint8Array) {
          retained.push(bytes);
          await Promise.resolve();
        } },
      };
      assert.equal((await fmt(context, { limits: { retainedBytes } })).exitCode, 0);
      assert.deepEqual(run.stderr, []);
      assert.deepEqual(writesBeforeInput, [0, 0, 1, 2, 3]);
      assert.deepEqual(retained, chunks, 'keep exact bytes and write boundaries after later writes');
      assert.equal(new Set(retained.map(bytes => bytes.buffer)).size, chunks.length);
      const backingBytes = retained.reduce((total, bytes) => total + bytes.buffer.byteLength, 0);
      assert.equal(backingBytes, chunks.length * (size === 1024 && retainedBytes === Infinity ? size : 16384));
    });
  }
}
test('finite retention reserves the output batch before admitting a source chunk', async () => {
  const run = fixture([], 'x'.repeat(7000));
  assert.equal((await fmt(run.context, { limits: { retainedBytes: 32768 } })).exitCode, 1);
  assert.match(new TextDecoder().decode(Uint8Array.from(run.stderr)), /source chunk retention limit exceeded/);
  assert.deepEqual(run.stdout, []);
  const admitted = fixture([], 'x'.repeat(4096));
  assert.equal((await fmt(admitted.context, { limits: { retainedBytes: 32768 } })).exitCode, 0);
  assert.deepEqual(admitted.stdout, [...encoder.encode('x'.repeat(4096) + '\n')]);
});
test('source admission reserves full and partial output copies beside the batch', async t => {
  const input = 'a'.repeat(6264);
  const slice = Uint8Array.prototype.slice;
  const set = Uint8Array.prototype.set;
  let allowance = 32768;
  const events: number[] = [];
  t.mock.method(Uint8Array.prototype, 'slice', function (this: Uint8Array, start = 0, end = this.length) {
    if (this.length === 1024) {
      assert.ok(input.length + 10120 + 16384 + end - start <= allowance, 'admit the event before allocating its copy');
      events.push(end - start);
    }
    return slice.call(this, start, end);
  });
  t.mock.method(Uint8Array.prototype, 'set', function (this: Uint8Array, source: ArrayLike<number>, offset?: number) {
    if (this.length === 16384 && source instanceof Uint8Array) {
      assert.notEqual(this.buffer, source.buffer);
      assert.ok(input.length + 10120 + this.byteLength + source.buffer.byteLength <= allowance);
    }
    return set.call(this, source, offset);
  });
  const rejected = fixture([], input);
  assert.equal((await fmt(rejected.context, { limits: { retainedBytes: allowance } })).exitCode, 1);
  assert.match(new TextDecoder().decode(Uint8Array.from(rejected.stderr)), /source chunk retention limit exceeded/);
  assert.equal(events.length, 0);
  assert.deepEqual(rejected.stdout, []);
  assert.equal(rejected.returned(), 1);

  allowance = 33792;
  const admitted = fixture([], input);
  const retained: Uint8Array[] = [], snapshots: Uint8Array[] = [];
  let writing = false;
  const context = { ...admitted.context, stdout: { async write(bytes: Uint8Array) {
    assert.equal(writing, false);
    writing = true;
    retained.push(bytes);
    snapshots.push(slice.call(bytes));
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.deepEqual(bytes, snapshots.at(-1));
    writing = false;
  } } };
  assert.equal((await fmt(context, { limits: { retainedBytes: allowance } })).exitCode, 0);
  assert.equal(writing, false);
  assert.ok(events.includes(1024));
  assert.equal(events.at(-1), 121);
  assert.deepEqual(retained, snapshots);
  assert.deepEqual(retained.flatMap(bytes => [...bytes]), [...encoder.encode(input + '\n')]);
  assert.deepEqual(admitted.stderr, []);
});
test('VFS allocation admission shares the batch allowance and small limits keep streaming', async () => {
  const run = fixture(['file'], '');
  let maximum = Infinity;
  const context = { ...run.context, fs: await retainedFixture(async (_path, options) => {
      maximum = options.maxBytes;
      return encoder.encode('one two');
  }) } as unknown as CommandContext;
  assert.equal((await fmt(context, { limits: { retainedBytes: 32768 } })).exitCode, 0);
  assert.ok(maximum + 10120 + 1024 + 16384 <= 32768, 'source, engine, output event and batch must fit together');
  const small = fixture([], 'x'.repeat(4096));
  assert.equal((await fmt(small.context, { limits: { retainedBytes: 16384 } })).exitCode, 0);
  assert.deepEqual(small.stdout, [...encoder.encode('x'.repeat(4096) + '\n')]);
});
test('quota partial publication awaits the sink and does not retry a failed write', async () => {
  const run = fixture(['-w20'], 'A'.repeat(10001) + ' end');
  let writes = 0, settled = false;
  const context = { ...run.context, stdout: { async write() {
    writes++;
    await Promise.resolve();
    settled = true;
    throw new FmtError('LIMIT', 'sink limit');
  } } };
  assert.equal((await fmt(context, { limits: { outputBytes: 1500 } })).exitCode, 1);
  assert.equal(writes, 1);
  assert.equal(settled, true);
  assert.equal(run.returned(), 1);
});
test('cancellation while publishing a batch does not retry output or resume input', async () => {
  const run = fixture([], 'x'.repeat(10001));
  const controller = new AbortController();
  const reason = new Error('cancel output');
  let writes = 0;
  const context = { ...run.context, signal: controller.signal, stdout: { async write() {
    writes++;
    controller.abort(reason);
    await Promise.resolve();
  } } };
  await assert.rejects(fmt(context), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(run.returned(), 1);
});
test('cleanup drains admitted native lookup and prevents later open', async () => {
  const run = fixture(['file'], '');
  let admit!: () => void;
  const admitted = new Promise<void>(resolve => { admit = resolve; });
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  let acquired = false;
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, '/file', encoder.encode('unexpected'));
  const core = memory;
  const lookup = core.lookup.bind(core);
  const open = core.open.bind(core);
  core.lookup = async (...args) => {
    admit();
    await released;
    return lookup(...args);
  };
  core.open = async (...args) => { acquired = true; return open(...args); };
  const context = { ...run.context, fs: core };
  const pending = fmt(context);
  await admitted;
  let settled = false;
  const cleanup = run.cleanups[0]!();
  void cleanup.then(() => { settled = true; });
  try {
    // Native lookup can retain an inode; cleanup drains it before settling.
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    assert.equal(settled, false);
  } finally { release(); await cleanup; await pending; }
  assert.equal(acquired, false);
  assert.equal(run.cleanups[0]!(), cleanup);
});
test('SDK captures literal argument bytes before asynchronous acquisition', async () => {
  const run = fixture([], 'aa bb cc dd ee');
  const argument = encoder.encode('-w8');
  const pending = fmt(run.context, { arguments: [argument] });
  argument.fill(120);
  assert.equal((await pending).exitCode, 0);
  assert.deepEqual(run.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
});
test('empty SDK arguments replace context arguments before count admission', async () => {
  for (const args of [[], ['unused']]) {
    const run = fixture(args, 'a');
    assert.equal((await fmt(run.context, { arguments: [], limits: { maxArguments: 0 } })).exitCode, 0);
    assert.deepEqual(run.stdout, [...encoder.encode('a\n')]);
    assert.deepEqual(run.stderr, []);
    assert.equal(run.acquired(), 1);
  }
});
test('typed SDK arguments fit their count limit independently of discarded context arguments', async () => {
  const run = fixture(['--unknown', 'unused', 'unused', 'unused'], 'aa bb cc dd ee');
  // width produces exactly three arguments: -w, 8, --.
  assert.equal((await fmt(run.context, { width: 8, limits: { maxArguments: 3 } })).exitCode, 0);
  assert.deepEqual(run.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
  assert.deepEqual(run.stderr, []);
  assert.equal(run.acquired(), 1);
});
test('selected CLI and SDK argument limits reject before stdin or filesystem acquisition', async () => {
  for (const sdk of [false, true]) {
    for (const limits of [{ maxArguments: 0 }, { argumentBytes: 0 }]) {
      for (const argument of ['-', 'file']) {
        const run = fixture(sdk ? [] : [argument], 'unused');
        let opened = 0;
        run.context.fs.open = async () => { opened++; throw new Error('invalid arguments opened a file'); };
        const result = sdk
          ? await fmt(run.context, { arguments: [encoder.encode(argument)], limits })
          : await fmtCommand({ limits }).execute(run.context);
        assert.equal(result.exitCode, 1);
        assert.equal(run.acquired(), 0);
        assert.equal(opened, 0);
        assert.deepEqual(run.stdout, []);
        assert.match(new TextDecoder().decode(Uint8Array.from(run.stderr)), /argument.*limit exceeded/i);
      }
    }
  }
});
test('selected context arguments retain carrier identity validation', async () => {
  const run = fixture([], 'unused');
  assert.equal((await fmt({ ...run.context, args: ['-w8'] })).exitCode, 1);
  assert.equal(run.acquired(), 0);
  assert.deepEqual(run.stdout, []);
  assert.match(new TextDecoder().decode(Uint8Array.from(run.stderr)), /argument identity/i);
});
test('native reads bound allocations by the input limit', async () => {
  const run = fixture(['file'], '');
  let maximum: number | undefined;
  const context = { ...run.context, fs: await retainedFixture(async (_path, options) => {
      maximum = options.maxBytes;
      throw new FsError('EFBIG');
  }) } as unknown as CommandContext;
  assert.equal((await fmt(context, { limits: { inputBytes: 1 } })).exitCode, 1);
  assert.equal(maximum, 1);
});
test('source chunk admission and fragmentation do not call producer overrides', async () => {
  const run = fixture([], '');
  const bytes = encoder.encode('one two');
  for (const property of ['length', 'byteLength', 'subarray', 'constructor']) Object.defineProperty(bytes, property, { get() { throw new Error(`Producer ${property} queried`); } });
  const context = { ...run.context, stdin: (async function* () { yield bytes; })() };
  assert.equal((await fmt(context)).exitCode, 0);
  assert.deepEqual(run.stdout, [...encoder.encode('one two\n')]);
});
test('released profile reports stdin I/O failures rather than succeeding silently', async () => {
  const run = fixture([], '');
  const context = { ...run.context, stdin: (async function* () { throw new FsError('EIO'); yield new Uint8Array(); })() };
  assert.equal((await fmt(context)).exitCode, 1);
  assert.deepEqual(run.stderr, [...encoder.encode('fmt: read error: Input/output error\n')]);
});
test('released profile reports directory read failures through VFS without changing legacy controls', async () => {
  const run = fixture(['directory'], '');
  const memory = createMemoryFuseFileSystem();
  await mkdirFusePath(memory, '/directory');
  const context = { ...run.context, fs: memory };
  assert.equal((await fmt(context)).exitCode, 1);
  assert.deepEqual(run.stderr, [...encoder.encode("fmt: error reading 'directory': Is a directory\n")]);
});

test('locale names do not prevent CLI or SDK byte formatting', async () => {
  for (const env of [
    { LC_ALL: 'fr_FR.UTF-8' }, { LC_CTYPE: 'de_DE.utf8' }, { LANG: 'ja_JP.UTF-8' },
    { LC_ALL: 'fr_FR.UTF-8@euro' }, { LC_ALL: 'invented.UTF-8' },
    { LC_ALL: 'fr_FR.ISO-8859-1' }, { LANG: 'host-default' }, { LC_ALL: 'C' },
  ]) {
    for (const sdk of [false, true]) {
      const run = fixture(sdk ? [] : ['-w8'], 'aa bb cc dd ee');
      const context = { ...run.context, env };
      const result = sdk ? await fmt(context, { width: 8 }) : await fmtCommand().execute(context);
      assert.equal(result.exitCode, 0, JSON.stringify(env));
      assert.deepEqual(run.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
      assert.deepEqual(run.stderr, []);
      await run.cleanups[0]!();
    }
  }
});
test('help and version ignore locale availability without acquiring input', async () => {
  for (const locale of ['fr_FR.UTF-8', 'host-default']) {
    for (const argument of ['--help', '--version']) {
      for (const sdk of [false, true]) {
        const run = fixture(sdk ? [] : [argument], 'unused');
        let acquired = false;
        const context = { ...run.context, env: { LC_ALL: locale }, stdin: {
          [Symbol.asyncIterator]() { acquired = true; throw new Error('information acquired input'); },
        } };
        const result = sdk ? await fmt(context, { arguments: [encoder.encode(argument)] })
          : await fmtCommand().execute(context);
        assert.equal(result.exitCode, 0);
        assert.equal(acquired, false);
        const output = new TextDecoder().decode(Uint8Array.from(run.stdout));
        if (argument === '--help') assert.ok(output.startsWith('Usage: fmt '));
        else assert.equal(output, 'fmt (virtual-bash)\n');
        assert.deepEqual(run.stderr, []);
        await run.cleanups[0]!();
      }
    }
  }
});
test('diagnostic quoting follows locale encoding and environment precedence', async () => {
  for (const [env, quoted] of [
    [{ LC_ALL: 'fr_FR.UTF-8', LC_CTYPE: 'C' }, '‘é’'],
    [{ LC_ALL: '', LC_CTYPE: 'de_DE.utf8', LANG: 'C' }, '‘é’'],
    [{ LANG: 'ja_JP.UTF-8' }, '‘é’'],
    [{ LC_ALL: 'fr_FR.UTF-8@euro' }, '‘é’'],
    [{ LC_ALL: 'C', LC_CTYPE: 'fr_FR.UTF-8' }, "'\\303\\251'"],
    [{ LC_CTYPE: 'POSIX', LANG: 'fr_FR.UTF-8' }, "'\\303\\251'"],
    [{ LC_ALL: 'host-default' }, "'\\303\\251'"],
  ] as const) {
    const run = fixture(['-wé'], 'unused');
    let acquired = false;
    const context = { ...run.context, env, stdin: {
      [Symbol.asyncIterator]() { acquired = true; throw new Error('invalid width acquired input'); },
    } };
    assert.equal((await fmtCommand().execute(context)).exitCode, 1);
    assert.equal(acquired, false);
    assert.deepEqual(run.stdout, []);
    assert.deepEqual(run.stderr, [...encoder.encode(`fmt: invalid width: ${quoted}\n`)]);
  }
});
test('explicit empty SDK profile is rejected rather than selecting the default', async () => {
  for (const sdk of [false, true]) {
    const run = fixture([], '');
    let acquired = false;
    const context = { ...run.context, stdin: {
      [Symbol.asyncIterator]() { acquired = true; throw new Error('invalid profile acquired input'); },
    } };
    const options = { profile: '' as never };
    const result = sdk ? await fmt(context, options) : await fmtCommand(options).execute(context);
    assert.equal(result.exitCode, 1);
    assert.equal(acquired, false);
    assert.deepEqual(run.stderr, [...encoder.encode('fmt: Unavailable fmt byte/locale profile\n')]);
  }
});

test('available explicit locale aliases and precedence keep byte formatting independent of decoding', async () => {
  for (const env of [
    { LC_ALL: 'C', LC_CTYPE: 'invented.UTF-8' }, { LC_ALL: 'POSIX' },
    { LC_ALL: 'C.UTF-8' }, { LC_ALL: 'C.utf8' }, { LC_ALL: 'en_US.UTF-8' },
    { LC_ALL: '', LC_CTYPE: 'C', LANG: 'invented.UTF-8' },
  ]) {
    const run = fixture(['-w1'], 'é\u00a0é');
    assert.equal((await fmt({ ...run.context, env })).exitCode, 0);
    assert.deepEqual(run.stdout, [...encoder.encode('é\u00a0é\n')]);
    assert.deepEqual(run.stderr, []);
  }
});

test('file boundaries reset tab state and keep stdin separate, with identical CLI/SDK bytes', async () => {
  const args = ['first', '-', 'second', '-'];
  for (const sdk of [false, true]) {
    const run = fixture(sdk ? [] : args, 'stdin words');
    const files = new Map([
      ['/first', encoder.encode('\tone\n        two')],
      ['/second', encoder.encode('        three\n        four')],
    ]);
    const reads: string[] = [];
    const context = { ...run.context, fs: await retainedFixture(async (path, options) => {
        options.signal.throwIfAborted(); reads.push(path);
        const bytes = files.get(path)!;
        assert.equal(options.maxBytes, 4096);
        return bytes.slice();
    }) } as unknown as CommandContext;
    const result = sdk ? await fmt(context, { arguments: args.map(arg => encoder.encode(arg)) })
      : await fmtCommand().execute(context);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(reads, ['/first', '/second']);
    assert.deepEqual(run.stdout, [...encoder.encode('\tone two\nstdin words\n        three four\n')]);
    assert.deepEqual(run.stderr, []);
    await run.cleanups[0]!();
  }
});

test('typed SDK options match grouped CLI options and own a literal byte prefix', async () => {
  const cli = fixture(['-cu', '-w8', '-p> '], '> aa bb cc dd ee');
  const sdk = fixture(['--unknown'], '> aa bb cc dd ee');
  const prefix = encoder.encode('> ');
  const pending = fmt(sdk.context, { width: 8, crown: true, uniform: true, prefix });
  prefix.fill(120);
  assert.equal((await pending).exitCode, 0);
  assert.equal((await fmtCommand().execute(cli.context)).exitCode, 0);
  assert.deepEqual(sdk.stdout, cli.stdout);
  assert.deepEqual(sdk.stderr, cli.stderr);
});
test('typed SDK operands are literal VFS paths, including flag-looking names', async () => {
  const run = fixture([], '');
  const reads: string[] = [];
  const context = { ...run.context, fs: await retainedFixture(async (path, options) => {
      assert.ok(run.cleanups.length); assert.equal(options.signal.aborted, false);
      reads.push(path); return encoder.encode('aa bb cc dd ee');
  }) } as unknown as CommandContext;
  assert.equal((await fmt(context, { width: 8, files: ['--unknown'] })).exitCode, 0);
  assert.deepEqual(reads, ['/--unknown']);
  assert.deepEqual(run.stdout, [...encoder.encode('aa bb cc\ndd ee\n')]);
});
test('typed SDK invalid goals use native parser errors; mixing argv and typed options fails', async () => {
  for (const options of [{ width: 10, goal: 20 }, { arguments: [], width: 8 }]) {
    const run = fixture([], 'unused');
    let acquired = false;
    const context = { ...run.context, stdin: { [Symbol.asyncIterator]() { acquired = true; throw new Error(); } } };
    assert.equal((await fmt(context, options)).exitCode, 1);
    assert.equal(acquired, false);
    assert.deepEqual(run.stdout, []);
    assert.deepEqual(run.stderr, [...encoder.encode('width' in options && 'goal' in options
      ? "fmt: invalid width: '20': Value too large for defined data type\n"
      : 'fmt: SDK arguments cannot be combined with formatting options\n')]);
  }
});

test('typed SDK byte admission rejects oversized prefix and operands before I/O', async () => {
  for (const options of [{ prefix: new Uint8Array(20) }, { files: ['x'.repeat(20)] }, { width: Number.NaN }]) {
    const run = fixture([], 'unused');
    let acquired = false;
    const context = { ...run.context, stdin: { [Symbol.asyncIterator]() { acquired = true; throw new Error(); } } };
    assert.equal((await fmt(context, { ...options, limits: { argumentBytes: 10 } })).exitCode, 1);
    assert.equal(acquired, false);
    assert.deepEqual(run.stdout, []);
  }
});

test('typed SDK shares zero widths, goal-only defaults and mode precedence with CLI', async () => {
  for (const [options, args] of [
    [{ width: 0 }, ['-w0']], [{ goal: 0 }, ['-g0']], [{ goal: 20 }, ['-g20']],
    [{ split: true, crown: true, tagged: true, uniform: true }, ['-sctu']],
    [{ crown: true, tagged: true }, ['-ct']],
  ] as const) {
    const input = '  aa bb cc dd ee\n    ff gg hh\n';
    const cli = fixture([...args], input), sdk = fixture([], input);
    assert.equal((await fmt(sdk.context, options)).exitCode, 0);
    assert.equal((await fmtCommand().execute(cli.context)).exitCode, 0);
    assert.deepEqual(sdk.stdout, cli.stdout);
    assert.deepEqual(sdk.stderr, cli.stderr);
  }
});

async function retainedFixture(load: (path: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Uint8Array>): Promise<CommandContext['fs']> {
  const memory = createMemoryFuseFileSystem();
  const core = memory;
  for (const name of ['file', 'first', 'second', '--unknown']) {
    await writeFuseFile(memory, '/' + name, new Uint8Array());

  }
  const paths = new Map<FuseInode, string>();
  const lookup = core.lookup.bind(core);
  core.lookup = async (...args) => {
    const entry = await lookup(...args);
    paths.set(entry.ino, '/' + new TextDecoder().decode(args[1]));
    return entry;
  };
  const data = new Map<FuseFileHandle, Uint8Array>();
  core.read = async (ino, fh, position, maximum, options) => {
    let bytes = data.get(fh);
    if (!bytes) {
      bytes = await load(paths.get(ino)!, { signal: options!.signal!, maxBytes: maximum });
      data.set(fh, bytes);
    }
    const offset = Number(position);
    return bytes.slice(offset, offset + maximum);
  };
  const release = core.release.bind(core);
  core.release = async (ino, fh) => { data.delete(fh); await release(ino, fh); };
  return core;
}
