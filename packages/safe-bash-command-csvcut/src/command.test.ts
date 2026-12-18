import { nativeSource } from './test-filesystem.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createCommandArguments, commandRuntimeIdentity, type CommandContext } from 'safe-bash-contracts/command';
import { csvcut, csvcutCommand, parseCsvcutArguments } from './command.js';
import { shellValueFromBytes } from 'safe-bash-contracts/value';
import { CsvBudget } from 'safe-bash-csv-engine';
const encoder = new TextEncoder(), decoder = new TextDecoder();
function fixture(args: string[], input: string | Uint8Array, chunks = 1) {
  const carrier = createCommandArguments(args), output: number[] = [], errors: number[] = [];
  const cleanups: (() => Promise<void>)[] = [];
  let retired = 0, acquired = 0;
  const context = {
    command: 'csvcut', args: carrier.args, argumentValues: carrier, cwd: '/data', env: {},
    signal: new AbortController().signal,
    stdin: { [Symbol.asyncIterator]() {
      assert.ok(cleanups.length); acquired++;
      const bytes = typeof input === 'string' ? encoder.encode(input) : input; let offset = 0;
      return { async next() { if (offset === bytes.length) return { done: true, value: undefined };
        const value = bytes.slice(offset, offset + chunks); offset += value.length; return { done: false, value }; },
      async return() { retired++; return { done: true, value: undefined }; } };
    } },
    stdout: { async write(bytes: Uint8Array) { await Promise.resolve(); output.push(...bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(...bytes); } },
    registerCleanup(fn: () => Promise<void>) { cleanups.push(fn); }, fs: {},
  } as unknown as CommandContext;
  return { context, cleanups, output: () => decoder.decode(new Uint8Array(output)), errors: () => decoder.decode(new Uint8Array(errors)), retired: () => retired, acquired: () => acquired };
}
test('empty, omitted and dash operands read stdin in CLI and SDK calls', async () => {
  // csvkit 2.2.0 opens stdin when the path is falsey or '-'.
  for (const input of ['a,b\nx,y\n', 'a,b\nx\0y,z\n']) {
    for (const args of [[], ['-'], ['']]) {
      const run = fixture(args, input);
      const context = { ...run.context, get fs(): CommandContext['fs'] { return assert.fail('stdin must not access the VFS'); } };
      assert.equal((await csvcutCommand.execute(context)).exitCode, 0);
      assert.equal(run.output(), input);
      assert.equal(run.errors(), '');
      assert.equal(run.acquired(), 1);
      await Promise.all(run.cleanups.map(cleanup => cleanup()));
      assert.equal(run.retired(), 1);
    }
  }
  const run = fixture([], 'a,b\nx,y\n');
  const context = { ...run.context, get fs(): CommandContext['fs'] { return assert.fail('stdin must not access the VFS'); } };
  assert.equal((await csvcut(context, { filePath: '' })).exitCode, 0);
  assert.equal(run.output(), 'a,b\nx,y\n');
  assert.equal(run.errors(), '');
  assert.equal(run.acquired(), 1);
  await Promise.all(run.cleanups.map(cleanup => cleanup()));
  assert.equal(run.retired(), 1);
});

test('empty operands retain stdin input, output and work limits', async () => {
  for (const limits of [{ inputBytes: 0 }, { outputBytes: 0 }, { work: 0 }]) {
    for (const sdk of [false, true]) {
      const run = fixture([''], 'a,b\nx,y\n');
      const context = { ...run.context, get fs(): CommandContext['fs'] { return assert.fail('stdin must not access the VFS'); } };
      assert.equal((await csvcut(context, sdk ? { filePath: '' } : undefined, { limits })).exitCode, 1);
      assert.equal(run.output(), '');
      await Promise.all(run.cleanups.map(cleanup => cleanup()));
      assert.equal(run.retired(), run.acquired());
    }
  }
});

test('empty operands preserve cancellation and retire stdin once', async () => {
  for (const sdk of [false, true]) {
    const run = fixture([''], 'a,b\nx,y\n'), controller = new AbortController();
    const reason = new Error('stop csvcut');
    const context = { ...run.context, signal: controller.signal,
      get fs(): CommandContext['fs'] { return assert.fail('stdin must not access the VFS'); },
      stdout: { async write() { controller.abort(reason); controller.signal.throwIfAborted(); } }
    };
    await assert.rejects(csvcut(context, sdk ? { filePath: '' } : undefined), error => error === reason);
    await Promise.all(run.cleanups.map(cleanup => cleanup()));
    assert.equal(run.acquired(), 1);
    assert.equal(run.retired(), 1);
    assert.equal(run.errors(), '');
  }
});

test('blocked output cancellation preserves its reason, emits only the admitted header and drains cleanup', async () => {
  for (const reason of [false, 0, '', null]) {
    const run = fixture([], 'a\nx\n'), controller = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>(resolve => { started = resolve; });
    let writes = 0;
    const context = { ...run.context, signal: controller.signal, stdout: {
      async write(bytes: Uint8Array) {
        writes++; assert.equal(decoder.decode(bytes), 'a\n'); started();
        await new Promise<void>((_resolve, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
      }
    } };
    const pending = csvcut(context); const rejected = assert.rejects(pending, error => error === reason);
    await ready; controller.abort(reason); await rejected;
    await Promise.all(run.cleanups.map(cleanup => cleanup()));
    assert.equal(writes, 1); assert.equal(run.retired(), 1); assert.equal(run.errors(), '');
  }
});

test('transport failure remains a failure after admission and a fresh invocation recovers', async () => {
  const run = fixture([], 'a\nx\n'), failure = new Error('destination denied');
  let writes = 0;
  const context = { ...run.context, stdout: { async write(bytes: Uint8Array) {
    if (++writes === 1) await run.context.stdout.write(bytes);
    else throw failure;
  } } };
  await assert.rejects(csvcut(context), error => error === failure);
  await Promise.all(run.cleanups.map(cleanup => cleanup()));
  assert.equal(run.output(), 'a\n'); assert.equal(run.errors(), ''); assert.equal(run.retired(), 1);
  const next = fixture([], 'a\nx\n'); assert.equal((await csvcut(next.context)).exitCode, 0);
  assert.equal(next.output(), 'a\nx\n');
});

test('each command ledger rejects exhausted quotas without masking status or retaining the input', async () => {
  for (const limits of [{ inputBytes: 0 }, { decodedBytes: 0 }, { retainedBytes: 0 }, { fieldBytes: 0 }, { cells: 0 }, { scannedCells: 0 }, { work: 0 }, { outputBytes: 0 }, { argumentBytes: 0 }]) {
    const run = fixture(['-c1'], 'a\nx\n');
    assert.equal((await csvcut(run.context, undefined, { limits })).exitCode, 1);
    assert.equal(run.output(), '');
    await Promise.all(run.cleanups.map(cleanup => cleanup()));
    assert.equal(run.retired(), run.acquired());
  }
});
test('independent projection controls preserve CLI/SDK parity across byte chunks', async () => {
  const controls = [
    { args: ['-xc3,1,3'], options: { deleteEmptyRows: true, include: '3,1,3' }, input: 'id,value,note\na,1,\nb,2,\nc,3,0\nshort\n', expected: 'note,id,note\n,a,\n,b,\n0,c,0\n,short,\n' },
    { args: ['-t', '-d;', '-c2'], options: { include: '2', dialect: { tabs: true, delimiter: ';' } }, input: 'a\tb\nx\ty\n', expected: 'b\ny\n' },
    { args: ['-C1-2'], options: { exclude: '1-2' }, input: 'a,b\nx,y\n', expected: '\n\n' },
    { args: ['-n', '--zero'], options: { names: true, zero: true }, input: 'a,b\nx,y\n', expected: '  0: a\n  1: b\n' },
    { args: [], options: {}, input: '', expected: '\n' },
    { args: ['-c1'], options: { include: '1' }, input: '', expected: '\n' },
    { args: ['-c', 'missing'], options: { include: 'missing' }, input: '', expected: '\n' },
    { args: ['--linenumbers', '-c1'], options: { lineNumbers: true, include: '1' }, input: '', expected: 'line_number\n' },
    { args: ['-c1'], options: { include: '1' }, input: '\nAda,1\n', expected: '\n\n' },
  ];
  assert.equal(csvcutCommand.runtimeIdentity, commandRuntimeIdentity);
  for (const control of controls) for (const chunks of [1, 4096]) {
    const cli = fixture(control.args, control.input, chunks), sdk = fixture([], control.input, chunks);
    assert.equal((await csvcutCommand.execute(cli.context)).exitCode, 0);
    assert.equal((await csvcut(sdk.context, control.options)).exitCode, 0);
    assert.equal(cli.output(), control.expected); assert.equal(sdk.output(), control.expected);
    assert.equal(cli.errors(), ''); assert.equal(cli.retired(), 1);
    await Promise.all(cli.cleanups.map(fn => fn())); assert.equal(cli.retired(), 1);
  }
});
test('grammar rejects unknown and later-source flags before input acquisition', async () => {
  for (const args of [['--ignore-unknown-columns'], ['--unknown'], ['-c'], ['--names=yes'], ['one', 'two']]) {
    const run = fixture(args, 'a\n');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 2);
    assert.equal(run.acquired(), 0); assert.equal(run.output(), ''); assert.match(run.errors(), /^usage: csvcut/);
  }
});
// csvkit 2.2.0 uses argparse help/version actions, which exit at the first action.
for (const [args, action] of [
  [['--help', '-c'], '--help'],
  [['-V', '-u9'], '-V'],
  [['-V', '-h'], '-V'],
  [['-h', '-V'], '--help'],
  [['--version', '--maxfieldsize=invalid'], '-V'],
  [['-hV'], '--help'],
  [['-Vh'], '-V'],
] as const) test(`first help/version action exits immediately: ${args.join(' ')}`, async () => {
  const control = fixture([action], '');
  assert.equal((await csvcutCommand.execute(control.context)).exitCode, 0);
  const run = fixture([...args], 'unused');
  const context = { ...run.context,
    get fs(): CommandContext['fs'] { return assert.fail('exit actions must not access the VFS'); }
  };
  assert.equal((await csvcutCommand.execute(context)).exitCode, 0);
  assert.equal(run.output(), control.output());
  assert.equal(run.errors(), '');
  assert.equal(run.acquired(), 0);
  await Promise.all(run.cleanups.map(cleanup => cleanup()));
  assert.equal(run.retired(), 0);
});

test('help/version actions preserve earlier argument errors', async () => {
  for (const args of [['-u9', '-V'], ['-zinvalid', '--help'], ['-c', '-h'], ['--help=yes'], ['--version=yes']]) {
    const run = fixture(args, 'unused');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 2);
    assert.equal(run.output(), '');
    assert.notEqual(run.errors(), '');
    assert.equal(run.acquired(), 0);
  }
});

test('help/version actions retain whole-argv admission and bounded output', async () => {
  for (const action of ['--help', '--version']) {
    const control = fixture([action], '');
    assert.equal((await csvcutCommand.execute(control.context)).exitCode, 0);
    const length = encoder.encode(control.output()).length;
    for (const outputBytes of [0, length - 1, length]) {
      const run = fixture([action, '-u9'], 'unused');
      assert.equal((await csvcut(run.context, undefined, { limits: { outputBytes } })).exitCode, outputBytes === length ? 0 : 1);
      assert.equal(run.output(), outputBytes === length ? control.output() : '');
      assert.ok(encoder.encode(run.output() + run.errors()).length <= outputBytes);
      assert.equal(run.acquired(), 0);
    }
    const oversized = fixture([action, 'x'.repeat(100)], 'unused');
    assert.equal((await csvcut(oversized.context, undefined, { limits: { argumentBytes: 100 } })).exitCode, 1);
    assert.equal(oversized.output(), '');
    assert.equal(oversized.acquired(), 0);
    const invalid = fixture([], 'unused');
    const carrier = createCommandArguments([action, shellValueFromBytes(new Uint8Array([255]))]);
    assert.equal((await csvcut({ ...invalid.context, args: carrier.args, argumentValues: carrier })).exitCode, 2);
    assert.equal(invalid.output(), '');
    assert.equal(invalid.errors(), 'csvcut: Arguments must be valid UTF-8\n');
    assert.equal(invalid.acquired(), 0);
  }
});

test('grouped booleans, attached values, equals and literal operands', () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  assert.deepEqual(parseCsvcutArguments(['-xHc2', '--not-columns=missing', '--', '-literal'], budget), {
    deleteEmptyRows: true, headerless: true, include: '2', exclude: 'missing', filePath: '-literal', dialect: {}
  });
});
test('runtime CSV failures use status one with deterministic stderr', async () => {
  for (const args of [['-n'], ['-nH'], ['-cunknown']]) {
    const run = fixture(args, args.includes('-n') ? '' : 'a\nx\n');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 1);
    assert.equal(run.output(), ''); assert.match(run.errors(), /^(StopIteration|RequiredHeaderError|ColumnIdentifierError): /);
  }
});
test('literal VFS stream receives invocation cancellation; SDK uses the same capability', async () => {
  for (const sdk of [false, true]) {
    const run = fixture(sdk ? [] : ['--', '-literal'], '');
    const context = { ...run.context, fs: await nativeSource(['/data/-literal'], (path, options) => {
      assert.equal(path, '/data/-literal'); assert.ok(run.cleanups.length); options.signal.throwIfAborted();
      return (async function* () { yield encoder.encode('a,b\nx,y\n'); })();
    }) } as unknown as CommandContext;
    assert.equal((await (sdk ? csvcut(context, { filePath: '-literal' }) : csvcutCommand.execute(context))).exitCode, 0);
    assert.equal(run.output(), 'a,b\nx,y\n');
  }
});
test('cancellation preserves falsey reasons and cleanup retires a pending cooperative source', async () => {
  const run = fixture([], ''), controller = new AbortController();
  let started!: () => void; const ready = new Promise<void>(resolve => { started = resolve; });
  let returned = 0;
  const context = { ...run.context, signal: controller.signal, fs: await nativeSource(['/data/file'], (_path, { signal }) => {
    return { [Symbol.asyncIterator]() { return { next() { started(); return new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); }, async return() { returned++; return { done: true, value: undefined }; } }; } };
  }) } as unknown as CommandContext;
  const pending = csvcut(context, { filePath: 'file' }); await ready; controller.abort(0);
  await assert.rejects(pending, reason => reason === 0); assert.equal(returned, 1);
  await Promise.all(run.cleanups.map(fn => fn()));
});
test('byte argv rejects invalid UTF-8 before acquiring input', async () => {
  const run = fixture([], 'a\nx\n');
  const carrier = createCommandArguments([shellValueFromBytes(new Uint8Array([255]))]);
  assert.equal((await csvcut({ ...run.context, args: carrier.args, argumentValues: carrier })).exitCode, 2);
  assert.equal(run.acquired(), 0);
  assert.equal(run.errors(), 'csvcut: Arguments must be valid UTF-8\n');
});
test('SDK snapshots options before asynchronous resource acquisition', async () => {
  const run = fixture([], 'a;b\nx;y\n');
  const options = { include: '2', dialect: { delimiter: ';' } };
  const pending = csvcut(run.context, options); options.include = '1'; options.dialect.delimiter = ',';
  assert.equal((await pending).exitCode, 0); assert.equal(run.output(), 'b\ny\n');
});
test('output limits preserve complete rows and native VFS reads are bounded', async () => {
  const run = fixture([], 'a\nx\n');
  assert.equal((await csvcut(run.context, {}, { limits: { outputBytes: 3 } })).exitCode, 1);
  assert.equal(run.output(), 'a\n');
  const fallback = fixture([], '');
  const context = { ...fallback.context, fs: await retainedFixture(async (path, options) => {
    assert.equal(path, '/data/file'); assert.equal(options.maxBytes, 2); options.signal.throwIfAborted();
    return encoder.encode('a\n');
  }) } as unknown as CommandContext;
  assert.equal((await csvcut(context, { filePath: 'file' }, { limits: { inputBytes: 2 } })).exitCode, 0);
  assert.equal(fallback.output(), 'a\n');
});
test('producer bytes may be reused and overridden byte properties are never read', async () => {
  const run = fixture([], ''); const bytes = encoder.encode('a,b\n');
  for (const key of ['length', 'byteLength', 'subarray', 'buffer', 'byteOffset']) Object.defineProperty(bytes, key, { get() { throw new Error(key); } });
  let index = 0;
  const context = { ...run.context, stdin: { [Symbol.asyncIterator]() { return {
    async next() { if (index++ === 0) return { done: false, value: bytes }; if (index === 2) { bytes.set(encoder.encode('x,y\n')); return { done: false, value: bytes }; } return { done: true, value: undefined }; },
    async return() { return { done: true, value: undefined }; }
  }; } } } as unknown as CommandContext;
  assert.equal((await csvcut(context, { include: '2' })).exitCode, 0); assert.equal(run.output(), 'b\ny\n');
});
test('input iterator next is captured once and invoked with its original receiver', async () => {
  const run = fixture([], ''); let index = 0;
  const producer: AsyncIterator<Uint8Array> = {
    async next() { assert.equal(this, producer); if (index++ === 0) {
      producer.next = async () => { throw new Error('replacement next used'); };
      return { done: false, value: encoder.encode('a\nx\n') };
    } return { done: true, value: undefined }; },
    async return() { assert.equal(this, producer); return { done: true, value: undefined }; }
  };
  const context = { ...run.context, stdin: { [Symbol.asyncIterator]: () => producer } };
  assert.equal((await csvcut(context)).exitCode, 0); assert.equal(run.output(), 'a\nx\n');
});
test('registered invocation cleanup cancels cooperative reads and shares its completion', async () => {
  const run = fixture([], ''); let started!: () => void;
  const ready = new Promise<void>(resolve => { started = resolve; }); let retired = 0;
  const context = { ...run.context, fs: await nativeSource(['/data/file'], (_path, { signal }) => {
    return { [Symbol.asyncIterator]() { return {
      next() { started(); return new Promise<IteratorResult<Uint8Array>>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })); },
      async return() { retired++; return { done: true, value: undefined }; }
    }; } };
  }) } as unknown as CommandContext;
  const pending = csvcut(context, { filePath: 'file' }); const rejected = assert.rejects(pending, { code: 'INPUT', message: 'csvcut invocation closed' });
  await ready; const closing = run.cleanups[0]!(); assert.equal(run.cleanups[0]!(), closing);
  await closing; await rejected; assert.equal(retired, 1); assert.equal(run.output(), '');
});
test('standalone argument grammar accounts retained token and option allocations', () => {
  const budget = new CsvBudget({ retainedBytes: 0 }, new AbortController().signal);
  assert.throws(() => parseCsvcutArguments(['--columns=2,1'], budget), { code: 'LIMIT' });
});
test('standalone grammar bounds separate option values just like attached values', () => {
  for (const flag of ['-c', '--columns', '-e', '--encoding', '-d', '--delimiter']) {
    for (const limits of [{ retainedBytes: 500 }, { work: 20 }]) {
      const value = 'x'.repeat(1024);
      for (const args of [[flag, value], [flag.startsWith('--') ? `${flag}=${value}` : `${flag}${value}`]]) {
        const budget = new CsvBudget(limits, new AbortController().signal);
        assert.throws(() => parseCsvcutArguments(args, budget), { code: 'LIMIT' });
      }
    }
  }
});
test('SDK codec options match CLI qualification before input acquisition', async () => {
  for (const encoding of ['utf-8-sig', 'utf_8_sig', 'latin1']) {
    const cli = fixture(['-e', encoding], 'a\nx\n'), sdk = fixture([], 'a\nx\n');
    const a = await csvcut(cli.context), b = await csvcut(sdk.context, { encoding });
    assert.equal(a.exitCode, 0); assert.equal(b.exitCode, a.exitCode);
    assert.equal(sdk.output(), cli.output()); assert.equal(sdk.errors(), cli.errors());
  }
});
test('CLI and SDK reject unregistered codec spellings before acquiring input', async () => {
  // Python codecs.lookup rejects utf8-sig; it is not an alias of utf-8-sig.
  for (const encoding of ['utf8-sig', 'UTF8_SIG', 'unknown']) {
    const cli = fixture(['-e', encoding], 'unused'), sdk = fixture([], 'unused');
    assert.equal((await csvcut(cli.context)).exitCode, 1);
    assert.equal((await csvcut(sdk.context, { encoding })).exitCode, 1);
    for (const run of [cli, sdk]) {
      assert.equal(run.output(), '');
      assert.equal(run.errors(), 'csvcut: Unsupported CSV encoding\n');
      assert.equal(run.acquired(), 0);
      assert.equal(run.retired(), 0);
    }
  }
});
test('native field-size capability validates its integer grammar', async () => {
  for (const args of [['-zx'], ['--maxfieldsize=no'], ['-z', '1.5']]) {
    const run = fixture(args, 'unused');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 2);
    assert.equal(run.acquired(), 0); assert.equal(run.output(), '');
    assert.match(run.errors(), /csvcut: error: argument -[zu]\/--(maxfieldsize|quoting): invalid int value: /);
  }
  const run = fixture(['-z10'], 'unused');
  assert.equal((await csvcutCommand.execute(run.context)).exitCode, 0);
  assert.equal(run.acquired(), 1);
});

test('repeated quoting options qualify the final value and match SDK projection', async () => {
  for (const args of [['-u1', '--quoting=0'], ['--quoting=2', '-u0']]) {
    const cli = fixture(args, 'a,b\n"x,y",z\n', 1);
    const sdk = fixture([], 'a,b\n"x,y",z\n', 1);
    assert.equal((await csvcutCommand.execute(cli.context)).exitCode, 0);
    assert.equal((await csvcut(sdk.context, { dialect: { quoting: 0 } })).exitCode, 0);
    assert.equal(cli.output(), 'a,b\n"x,y",z\n');
    assert.equal(sdk.output(), cli.output());
    assert.equal(cli.errors(), '');
    assert.equal(cli.retired(), 1);
  }
  for (const args of [['-u0', '-u1'], ['-u3', '--quoting=2']]) {
    const run = fixture(args, '"a"\n1\n');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 0);
    assert.equal(run.acquired(), 1);
    assert.equal(run.errors(), '');
  }
  for (const args of [['-ux', '-u0'], ['--quoting=1.5', '-u0']]) {
    const run = fixture(args, 'unused');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 2);
    assert.equal(run.acquired(), 0);
    assert.match(run.errors(), /csvcut: error: argument -[zu]\/--(maxfieldsize|quoting): invalid int value: /);
  }
});

test('csvcut accepts encoding, quoting and native character field limits', async () => {
  for (const encoding of ['utf-8', 'utf8', 'ascii', 'latin1']) for (const quoting of ['1', '2']) {
    const f = fixture(['-c', '1', '-e', encoding, '-u', quoting, '-z', '4'], '"name"\n"foo"\n', 4096);
    assert.equal((await csvcut(f.context)).exitCode, 0, f.errors());
    assert.equal(f.output(), 'name\nfoo\n');
  }
  const over = fixture(['-z', '2'], 'a\n😀😀😀\n', 4096);
  assert.equal((await csvcut(over.context)).exitCode, 1);
  assert.match(over.errors(), /field/i);
});

test('csvcut yields under a frozen clock', async () => {
  const f = fixture([], 'name\n' + 'x\n'.repeat(2500), 16384);
  let ticks = 0;
  const timer = setInterval(() => ticks++, 0);
  try { assert.equal((await csvcut(f.context)).exitCode, 0); assert.ok(ticks > 0); }
  finally { clearInterval(timer); }
});

test("native input uses a finite window even with unlimited transfer limits", async () => {
  for (const limits of [{}, { inputBytes: Infinity, retainedBytes: Infinity }, { inputBytes: 1000 }, { retainedBytes: 1000 }]) {
    const run = fixture(['data.csv'], '');
    let reads = 0;
    const context = { ...run.context, fs: await retainedFixture(async (_path, options) => {
      reads++;
      assert.ok(options.signal instanceof AbortSignal);
      assert.ok(options.maxBytes > 0 && options.maxBytes <= 65536);
      if (limits.inputBytes === 1000 || limits.retainedBytes === 1000) assert.ok(options.maxBytes <= 1000);
      return encoder.encode('a\nx\n');
    }) };
    assert.equal((await csvcut(context, undefined, { limits })).exitCode, 0);
    assert.equal(reads, 1);
    assert.equal(run.output(), 'a\nx\n');
    await Promise.all(run.cleanups.map(cleanup => cleanup()));
  }
});

async function retainedFixture(load: (path: string, options: { signal: AbortSignal; maxBytes: number }) => Promise<Uint8Array>): Promise<CommandContext['fs']> {
  return nativeSource(['/data/file', '/data/data.csv'], (path, options) => (async function* () {
    yield await load(path, options);
  })());
}


test('exported PYTHONIOENCODING supplies the input default and explicit CLI/SDK codecs win', async () => {
  for (const sdk of [false, true]) {
    for (const explicit of [false, true]) {
      const run = fixture(!sdk && explicit ? ['-e', 'latin1'] : [], Uint8Array.of(97, 10, 233, 10));
      const context = { ...run.context, env: { PYTHONIOENCODING: explicit ? 'ascii' : 'latin1' } };
      assert.equal((await csvcut(context, sdk ? (explicit ? { encoding: 'latin1' } : {}) : undefined)).exitCode, 0, run.errors());
      assert.equal(run.output(), 'a\né\n');
      assert.equal(run.errors(), '');
      assert.equal(run.retired(), 1);
    }
  }
  const run = fixture([], Uint8Array.of(97, 10, 233, 10));
  assert.equal((await csvcut({ ...run.context, env: { PYTHONIOENCODING: 'ascii' } }, { dialect: { encoding: 'latin1' } })).exitCode, 0);
  assert.equal(run.output(), 'a\né\n');
  for (const encoding of ['', 'utf-8:ignore', 'utf-8:replace']) {
    const invalid = fixture([], 'unused');
    assert.equal((await csvcut({ ...invalid.context, env: { PYTHONIOENCODING: encoding } })).exitCode, 1);
    assert.equal(invalid.acquired(), 0);
    assert.equal(invalid.output(), '');
    assert.equal(invalid.errors(), 'csvcut: Unsupported CSV encoding\n');
  }
});

test('CLI and SDK read UTF-16 and Windows CSV exports with UTF-8 output', async () => {
  for (const [encoding, hex, expected] of [
    ['utf-16', 'fffe61000a00e9000a00', 'a\né\n'],
    ['windows-1252', '610ae9800a', 'a\né€\n'],
    ['utf-8-sig', 'efbbbf610ac3a90a', 'a\né\n'],
  ] as const) for (const sdk of [false, true]) {
    const bytes = Buffer.from(hex, 'hex');
    for (const named of [false, true]) {
      const run = fixture(sdk ? [] : ['-e', encoding, ...(named ? ['file'] : [])], bytes);
      const context = named ? { ...run.context, fs: await nativeSource(['/data/file'], () => (async function* () {
        for (const byte of bytes) yield Uint8Array.of(byte);
      })()) } : run.context;
      assert.equal((await csvcut(context, sdk ? { encoding, ...(named ? { filePath: 'file' } : {}) } : undefined)).exitCode, 0, run.errors());
      assert.equal(run.output(), expected);
      assert.equal(run.errors(), '');
      assert.equal(Buffer.from(hex, 'hex').equals(bytes), true);
    }
  }
});

test('named text files strip NUL and translate universal newlines after decoding', async () => {
  // Recorded csvkit 2.2.0 LazyFile/text-mode contract; stdin keeps its stream semantics.
  for (const [input, expected] of [
    ['a\0,b\r\nx\0y,z\r\n', 'a,b\nxy,z\n'],
    ['a\r\n"x\r\ny\rz\nq"\r\n', 'a\n"x\ny\nz\nq"\n'],
    ['a\n"x\r\0\ny"\n', 'a\n"x\n\ny"\n'],
    ['a,b\nx,y\n', 'a,b\nx,y\n'],
  ]) for (const encoding of ['utf-8', 'utf-16le']) for (const sdk of [false, true]) {
    const bytes = encoding === 'utf-8' ? encoder.encode(input) : Buffer.from(input!, 'utf16le');
    const original = Uint8Array.from(bytes);
    const run = fixture(sdk ? [] : ['-e', encoding, 'file'], '');
    let retired = 0;
    const context = { ...run.context, fs: await nativeSource(['/data/file'], () => (async function* () {
      try { for (const byte of bytes) yield Uint8Array.of(byte); }
      finally { retired++; }
    })()) };
    assert.equal((await csvcut(context, sdk ? { encoding, filePath: 'file' } : undefined)).exitCode, 0, run.errors());
    assert.equal(run.output(), expected);
    assert.equal(run.errors(), '');
    assert.equal(run.acquired(), 0);
    assert.equal(retired, 1);
    assert.deepEqual(Uint8Array.from(bytes), original);
  }
});

test('empty delimiter options use comma at the CLI and SDK invocation boundary', async () => {
  // Recorded csvkit 2.2.0 behavior: a falsey delimiter leaves the comma default.
  for (const args of [['-d', ''], ['--delimiter='], ['--delimiter', ''], ['-d;', '-d', '']]) {
    const run = fixture(args, 'a,b\nx,y\n');
    assert.equal((await csvcutCommand.execute(run.context)).exitCode, 0, run.errors());
    assert.equal(run.output(), 'a,b\nx,y\n');
    assert.equal(run.errors(), '');
    assert.equal(run.retired(), 1);
  }
  for (const [delimiter, tabs, input, expected] of [
    ['', false, 'a,b\nx,y\n', 'a,b\nx,y\n'],
    ['', true, 'a\tb\nx\ty\n', 'a,b\nx,y\n'],
    [';', false, 'a;b\nx;y\n', 'a,b\nx,y\n'],
    ['ab', false, 'unused', ''],
  ] as const) {
    for (const sdk of [false, true]) {
      const run = fixture(['-d', delimiter, ...(tabs ? ['-t'] : [])], input);
      const invocation = { dialect: { delimiter, tabs } };
      assert.equal((await csvcut(run.context, sdk ? invocation : undefined)).exitCode, delimiter === 'ab' ? 1 : 0);
      assert.equal(run.output(), expected);
      assert.equal(invocation.dialect.delimiter, delimiter);
      if (delimiter === 'ab') {
        assert.equal(run.acquired(), 0);
        assert.equal(run.errors(), 'TypeError: "delimiter" must be a 1-character string\n');
      } else {
        assert.equal(run.errors(), '');
        assert.equal(run.retired(), 1);
      }
    }
  }
});

test('empty delimiter normalization preserves comma budgets and raw argument admission', async () => {
  for (const limits of [{ inputBytes: 1 }, { outputBytes: 1 }, { work: 1 }, { retainedBytes: 1 }]) {
    for (const sdk of [false, true]) {
      const run = fixture(['-d', ''], 'a,b\nx,y\n');
      assert.equal((await csvcut(run.context, sdk ? { dialect: { delimiter: '' } } : undefined, { limits })).exitCode, 1);
      assert.equal(run.output(), '');
      assert.equal(run.retired(), run.acquired());
    }
  }
  for (const args of [['-d', ''], ['--delimiter='], ['--delimiter', '']]) {
    const argumentBytes = args.reduce((total, value) => total + value.length * 3, 0);
    for (const allowance of [argumentBytes - 1, argumentBytes]) {
      const run = fixture(args, 'a,b\nx,y\n');
      assert.equal((await csvcut(run.context, undefined, { limits: { argumentBytes: allowance } })).exitCode, allowance < argumentBytes ? 1 : 0);
      assert.equal(run.acquired(), allowance < argumentBytes ? 0 : 1);
    }
  }
});

test('empty delimiter invocations retain cancellation and input cleanup', async () => {
  for (const sdk of [false, true]) {
    const run = fixture(['-d', ''], 'a,b\nx,y\n'), controller = new AbortController();
    const reason = new Error('stop csvcut');
    const context = { ...run.context, signal: controller.signal, stdout: {
      async write() { controller.abort(reason); controller.signal.throwIfAborted(); }
    } };
    await assert.rejects(csvcut(context, sdk ? { dialect: { delimiter: '' } } : undefined), error => error === reason);
    await Promise.all(run.cleanups.map(cleanup => cleanup()));
    assert.equal(run.acquired(), 1);
    assert.equal(run.retired(), 1);
    assert.equal(run.errors(), '');
  }
});
