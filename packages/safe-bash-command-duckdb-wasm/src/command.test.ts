import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runMediaWasm, mediaWasmLimits } from 'safe-bash-media-wasm';
import { createMemoryFuseFileSystem, setattrFusePath } from '@poe-code/safe-fs/core';
import { writeFuseFile, readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { commandRuntimeIdentity, toByteSource, type CommandContext } from 'safe-bash-contracts';
import { createDuckdbCommand, createDuckdbCommands, duckdbCommands, preloadDuckdbWasm, type DuckdbCommandsOptions } from '../dist/index.js';

async function run(fs: ReturnType<typeof createMemoryFuseFileSystem>, args: string[], stdin = '', options: DuckdbCommandsOptions = {}, overrides: Partial<CommandContext> = {}) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createDuckdbCommand(options).execute({ command: 'duckdb', args, fs, cwd: '/', env: {}, stdin: toByteSource(stdin),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000), ...overrides });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

test('exposes the upstream command name, plugin and bounded options', () => {
  assert.equal(createDuckdbCommand().name, 'duckdb');
  assert.equal(createDuckdbCommand().runtimeIdentity, commandRuntimeIdentity);
  assert.equal(createDuckdbCommands().length, 1);
  assert.equal(duckdbCommands().name, 'duckdb-wasm-commands');
  assert.throws(() => createDuckdbCommand({ limits: { memoryBytes: 1 } }));
});

test('real DuckDB executes analytical SQL from arguments and stdin', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-json', '-c', 'select sum(i) as total from range(100) t(i)']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ total: '4950' }]);
    const input = await run(fs, ['-csv', '-header'], "select 'café' as name, 42 as answer;");
    assert.equal(input.exitCode, 0, input.stderr);
    assert.equal(input.stdout, 'name,answer\ncafé,42\n');
    const version = await run(fs, ['--version']);
    assert.equal(version.exitCode, 0, version.stderr);
    assert.match(version.stdout, /v1\./);
  } finally { await fs.destroy(); }
});

test('reads CSV, writes Parquet, queries JSON and persists a database through SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/in.csv', new TextEncoder().encode('name,value\na,2\nb,3\n'));
    await writeFuseFile(fs, '/in.json', new TextEncoder().encode('[{"value":4},{"value":5}]'));
    const create = await run(fs, ['/db.duckdb', '-c', "create table items as select * from read_csv('/in.csv'); copy items to '/out.parquet' (format parquet);"]);
    assert.equal(create.exitCode, 0, create.stderr);
    assert.equal(new TextDecoder().decode((await readFuseFile(fs, '/out.parquet')).subarray(0, 4)), 'PAR1');
    assert.equal((await run(fs, ['-readonly', '/db.duckdb', 'select sum(value) from items'])).stdout, '5\n');
    const query = await run(fs, ['-csv', '/db.duckdb', 'select sum(value) from items union all select sum(value) from read_parquet(\'/out.parquet\') union all select sum(value) from read_json(\'/in.json\')']);
    assert.equal(query.exitCode, 0, query.stderr);
    assert.equal(query.stdout, '5\n5\n9\n');
    const readonly = await run(fs, ['-readonly', '/db.duckdb', 'insert into items values (\'c\',4)']);
    assert.equal(readonly.exitCode, 1);
    assert.match(readonly.stderr, /read-only/);
    assert.equal((await run(fs, ['-readonly', '/db.duckdb', 'select count(*) from items'])).stdout, '2\n');
  } finally { await fs.destroy(); }
});

test('rejects invalid SQL, host paths, networking and unsupported options', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const args of [['-c', 'nonsense SQL'], ['-c', "select * from read_csv('/etc/passwd')"], ['-c', "select * from read_csv('https://example.com/file.csv')"], ['--unknown']]) {
      const result = await run(fs, args);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.length);
    }
    assert.equal((await run(fs, ['-c', 'select 1'])).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('bounds input, output, file writes and operations', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [limits, args, input] of [
      [{ maxInputBytes: 4 }, [], 'select 12345'],
      [{ maxOutputBytes: 4 }, ['-c', "select 'too much output'"], ''],
      [{ maxFileBytes: 4 }, ['-c', "copy (select 12345 as x) to '/out.csv'"], ''],
      [{ maxOperations: 1 }, ['-c', 'select 42'], ''],
    ] as const) {
      const result = await run(fs, [...args], input, { limits });
      assert.equal(result.exitCode, 1, result.stderr);
      assert.match(result.stderr, /limit/);
    }
  } finally { await fs.destroy(); }
});

for (const kind of ['abort', 'budget', 'deadline']) {
  test(`interrupts active native SQL on ${kind}, releases memory and recovers`, async () => {
    const fs = createMemoryFuseFileSystem();
    const args = ['-c', "select 'ready'", '-c', 'select sum(sin(i)) from range(10000000000) t(i)'];
    let reserved = 0, ready = false, expired = false;
    const controller = new AbortController(), reason = new Error('stop active analytical query');
    try {
      const runQuery = run(fs, args, '', { limits: { timeoutMs: kind === 'deadline' ? 2000 : 10000 } }, {
        signal: controller.signal,
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
        stdout: { async write(bytes) {
          if (new TextDecoder().decode(bytes).includes('ready')) {
            ready = true;
            if (kind !== 'deadline') setTimeout(() => { expired = true; if (kind === 'abort') controller.abort(reason); }, 50);
          }
        } },
        checkBudget() { if (kind === 'budget' && expired) throw reason; },
      });
      if (kind === 'deadline') {
        const result = await runQuery;
        assert.equal(result.exitCode, 1);
        assert.match(result.stderr, /deadline/);
      } else await assert.rejects(runQuery, error => error === reason);
      assert.ok(ready, 'query engine must produce output before interruption');
      assert.equal(reserved, 0);
      assert.equal((await run(fs, ['-c', 'select 1'])).exitCode, 0);
    } finally { await fs.destroy(); }
  });
}

test('reads files spanning transport chunks and formats exact decimal results', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/large.csv', new TextEncoder().encode('value\n' + '12345\n'.repeat(20000)));
    const result = await run(fs, ['-json', '-c', "select sum(value) as total, -12.345::decimal(10,3) as decimal from read_csv('/large.csv')"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ total: '246900000', decimal: '-12.345' }]);
  } finally { await fs.destroy(); }
});

test('streams unbounded-sized results into the output limit before materializing them', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-c', 'select i from range(1000000000) t(i)'], '', { limits: { maxOutputBytes: 16 } });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.ok(result.stdout.startsWith('0\n1\n'));
  } finally { await fs.destroy(); }
});

test('preserves native timestamp text and exact fractions in CSV and JSON', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    // DuckDB 1.5.4 native spelling, including the recorded micro/nanosecond cases.
    const cases = [
      ["TIMESTAMP '2024-02-29 12:34:56.123456'", '2024-02-29 12:34:56.123456'],
      ["TIMESTAMP_NS '2024-02-29 12:34:56.123456789'", '2024-02-29 12:34:56.123456789'],
      ["TIMESTAMP_S '2024-02-29 12:34:56'", '2024-02-29 12:34:56'],
      ["TIMESTAMP_MS '2024-02-29 12:34:56.123'", '2024-02-29 12:34:56.123'],
      ["TIMESTAMPTZ '2024-02-29 12:34:56.123456+02'", '2024-02-29 10:34:56.123456+00'],
      ["TIMESTAMP_NS '1969-12-31 23:59:59.999999999'", '1969-12-31 23:59:59.999999999'],
      ["TIMESTAMP_NS '1970-01-01 00:00:00.100000000'", '1970-01-01 00:00:00.1'],
      ["TIMESTAMP_NS '2024-02-29 12:34:56.123456789'::VARCHAR", '2024-02-29 12:34:56.123456789'],
      ["TIMESTAMP '0001-02-29 (BC) 12:34:56.123456'", '0001-02-29 (BC) 12:34:56.123456'],
      ["TIMESTAMP '290000-01-01 00:00:00.000001'", '290000-01-01 00:00:00.000001'],
      ["TIMESTAMP 'infinity'", 'infinity'],
      ["TIMESTAMP '-infinity'", '-infinity'],
    ];
    const sql = 'select ' + cases.map(([expression], index) => `${expression} as v${index}`).join(', ');
    const expected = cases.map(([, value]) => value);
    const csv = await run(fs, ['-csv', '-noheader', '-c', sql]);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(csv.stdout, expected.join(',') + '\n');
    const json = await run(fs, ['-json', '-c', sql]);
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(json.stdout, JSON.stringify([Object.fromEntries(expected.map((value, index) => [`v${index}`, value]))]) + '\n');
    const nulls = 'select NULL::TIMESTAMP as us, NULL::TIMESTAMP_NS as ns, NULL::TIMESTAMPTZ as tz';
    assert.equal((await run(fs, ['-csv', '-c', nulls])).stdout, ',,\n');
    assert.equal((await run(fs, ['-json', '-c', nulls])).stdout, '[{"us":null,"ns":null,"tz":null}]\n');
    const nested = await run(fs, ['-json', '-c', "select {'times': [TIMESTAMP_NS '2024-02-29 12:34:56.123456789', NULL]} as nested, map(['time'], [TIMESTAMP '1969-12-31 23:59:59.999999']) as times"]);
    assert.equal(nested.exitCode, 0, nested.stderr);
    assert.deepEqual(JSON.parse(nested.stdout), [{ nested: { times: ['2024-02-29 12:34:56.123456789', null] }, times: { time: '1969-12-31 23:59:59.999999' } }]);
  } finally { await fs.destroy(); }
});

test('streams exact timestamps across Arrow batches and recovers after output exhaustion', async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    const sql = "select TIMESTAMP_NS '2024-02-29 12:34:56.123456789' as value from range(1000000000)";
    const result = await run(fs, ['-c', sql], '', { limits: { maxOutputBytes: 150000 } }, {
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /output limit/);
    assert.equal(result.stdout.length, 150000);
    assert.equal(result.stdout, '2024-02-29 12:34:56.123456789\n'.repeat(5000));
    assert.equal(reserved, 0);
    const recovery = await run(fs, ['-json', '-c', "select TIMESTAMP_NS '1969-12-31 23:59:59.999999999' as value"]);
    assert.equal(recovery.exitCode, 0, recovery.stderr);
    assert.equal(recovery.stdout, '[{"value":"1969-12-31 23:59:59.999999999"}]\n');
  } finally { await fs.destroy(); }
});

test('preserves sink and memory admission errors without retaining reservations', async () => {
  const fs = createMemoryFuseFileSystem(), reason = new Error('caller rejected');
  let reserved = 0;
  try {
    await assert.rejects(run(fs, ['-c', 'select 1'], '', {}, {
      memoryBudget: { reserve() { throw reason; } },
    }), error => error === reason);
    await assert.rejects(run(fs, ['-c', 'select 1'], '', {}, {
      stdout: { async write(bytes) { if (bytes.length) throw reason; } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }), error => error === reason);
    assert.equal(reserved, 0);
  } finally { await fs.destroy(); }
});

test('formats quoted CSV and nested exact JSON values and rejects unbundled extensions', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const csv = await run(fs, ['-csv', '-header', '-c', `select 'a,"b' as label, NULL as missing, 42::bigint as number`]);
    assert.equal(csv.exitCode, 0, csv.stderr);
    assert.equal(csv.stdout, 'label,missing,number\n"a,""b",,42\n');
    const json = await run(fs, ['-json', '-c', "select {'values': [1.25::decimal(10,2),-0.01::decimal(10,2)]} as nested"]);
    assert.equal(json.exitCode, 0, json.stderr);
    assert.deepEqual(JSON.parse(json.stdout), [{ nested: { values: ['1.25', '-0.01'] } }]);
    for (const sql of ["LOAD httpfs", "INSTALL httpfs; LOAD httpfs", "INSTALL httpfs FROM 'https://example.com/extensions'; LOAD httpfs", "select * from read_csv('/files/*.csv')"]) {
      const rejected = await run(fs, ['-c', sql]);
      assert.equal(rejected.exitCode, 1);
      assert.match(rejected.stderr, /packaged DuckDB extensions|globs are unavailable/);
    }
  } finally { await fs.destroy(); }
});

test('keeps distinct values in columns with duplicate aliases', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-csv', '-header', '-c', 'select 1 as x, 2 as x']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'x,x\n1,2\n');
  } finally { await fs.destroy(); }
});

test('formats decimals in typed map values', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const result = await run(fs, ['-json', '-c', "select map(['a','b'],[1.25::decimal(10,2),-0.01::decimal(10,2)]) as m"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), [{ m: { a: '1.25', b: '-0.01' } }]);
  } finally { await fs.destroy(); }
});

test('uses the upstream three-double open-file record with descriptor modification time', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, '/timestamp.csv', new TextEncoder().encode('value\n7\n'));
    await setattrFusePath(fs, '/timestamp.csv', { mtimeNs: 1700000000000000000n });
    const runtime = await preloadDuckdbWasm();
    // Inspect the real callback's allocation at the native ABI boundary while
    // the actual engine opens CSV through SafeFS. No replacement engine or FS.
    const source = runtime.source + `
      const originalCreate = createMedia;
      createMedia = async options => {
        const module = await originalCreate(options), callbacks = globalThis.DUCKDB_RUNTIME;
        const open = callbacks.openFile, callMain = module.callMain;
        let checked = false;
        callbacks.openFile = (mod, ...args) => {
          const malloc = mod._malloc, fstat = mod.FS.fstat;
          let allocated, modified;
          mod._malloc = size => { allocated = size; return malloc(size); };
          mod.FS.fstat = fd => { const stat = fstat(fd); modified = stat.mtime.getTime() / 1000; return stat; };
          let pointer;
          try { pointer = open(mod, ...args); }
          finally { mod._malloc = malloc; mod.FS.fstat = fstat; }
          if (pointer) {
            if (allocated !== 24 || mod.HEAPF64[pointer / 8 + 2] !== modified) throw new Error('Invalid native OpenedFile record');
            checked = true;
          }
          return pointer;
        };
        module.callMain = args => { const result = callMain(args); if (!checked) throw new Error('No file opened'); return result; };
        return module;
      };`;
    let stdout = '', stderr = '';
    const result = await runMediaWasm({ command: 'duckdb', args: ['-c', "select sum(value) from read_csv('/timestamp.csv')"],
      fs, cwd: '/', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    }, { source, module: runtime.module, threaded: false }, mediaWasmLimits());
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, '7\n');
  } finally { await fs.destroy(); }
});
