import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { gzipSync } from 'fflate';
import * as XLSX from '@e965/xlsx';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { createCommandArguments, toByteSource } from 'safe-bash-contracts';
import { createXanCommand, type XanLimits } from './index.js';
import { decompress } from './input-formats.js';
import { Budget } from './budget.js';
import { defaultLimits } from './options.js';

const encoder = new TextEncoder();
async function run(args: string[], input: string | Uint8Array = '', files: Record<string, string | Uint8Array> = {}, limits: Partial<XanLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  for (const [path, data] of Object.entries(files)) await writeFuseFile(fs, path, typeof data === 'string' ? encoder.encode(data) : data);
  const values = createCommandArguments(args), chunks: Uint8Array[] = [];
  let stderr = '';
  const result = await createXanCommand({ limits }).execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {}, fs,
    stdin: toByteSource(input), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  const bytes = new Uint8Array(chunks.reduce((n, chunk) => n + chunk.length, 0));
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return { ...result, bytes, stdout: new TextDecoder().decode(bytes), stderr, fs };
}
async function output(args: string[], input: string | Uint8Array, expected: string, files: Record<string, string | Uint8Array> = {}) {
  const result = await run(args, input, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, expected);
}

// PyArrow 22.0.0 decimal128 fixtures, Snappy, two rows per group; values
// independently read back with PyArrow. False/True selects plain/dictionary encoding.
for (const [storage, amount] of [['bytes', '9007199254740993.12'], ['int64', '90071992547409.93'], ['int32', '900.12']]) {
  for (const dictionary of ['False', 'True']) test(`Parquet ${storage} decimals remain exact (${dictionary})`, async () => {
    const bytes = await readFile(new URL(`./fixtures/parquet/decimal-${storage}-${dictionary}.parquet`, import.meta.url));
    const original = bytes.slice();
    const files = { '/amounts.parquet': bytes };
    const result = await run(['from', '/amounts.parquet'], '', files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, '');
    assert.equal(result.stdout, `id,amount\na,12.34\nb,${amount}\nc,-${amount}\nd,\n`);
    assert.deepEqual(await readFuseFile(result.fs, '/amounts.parquet'), new Uint8Array(original));
    await output(['from', '-s', 'amount', '/amounts.parquet'], '', `amount\n12.34\n${amount}\n-${amount}\n""\n`, files);
    await output(['from', '--row-group-index', '1', '/amounts.parquet'], '', `id,amount\nc,-${amount}\nd,\n`, files);
    await output(['from', '-s', 'amount,id', '--row-group-index', '0', '/amounts.parquet'], '', `amount,id\n12.34,a\n${amount},b\n`, files);
    await output(['from', '-s', 'id', '/amounts.parquet'], '', 'id\na\nb\nc\nd\n', files);
    await output(['from', '-s', 'amount,amount', '--row-group-index', '0', '/amounts.parquet'], '', `amount,amount\n12.34,12.34\n${amount},${amount}\n`, files);
    const limited = await run(['from', '/amounts.parquet'], '', files, { maxCellBytes: amount!.length });
    assert.equal(limited.exitCode, 1);
    assert.match(limited.stderr, /maxCellBytes/);
    assert.deepEqual(await readFuseFile(limited.fs, '/amounts.parquet'), new Uint8Array(original));
  });
}

// PyArrow 22.0.0 decimal128(9,0), decimal128(9,3), decimal128(25,3),
// Snappy/dictionary with store_decimal_as_integer=True; independently read back.
test('Parquet decimals preserve zero, fractional leading zeros and declared trailing zeros', async () => {
  const bytes = await readFile(new URL('./fixtures/parquet/decimal-scale.parquet', import.meta.url));
  await output(['from', '-f', 'parquet'], bytes, 'whole,fraction,wide\n0,0.000,0.000\n-1,-0.001,-0.001\n12345,0.010,0.010\n10,1.200,1.200\n');
});

// Recorded from xan 0.62.0-rc.2 (402b12355c991033e2bc275ac08564e4f57b8963).
test('JSON arrays use two-space indentation while JSON Lines stays compact', async () => {
  const input = 'name,n,g\nbob,2,a\nalice,4,b\ncarol,3,a\n';
  const expected = '[\n  {\n    "name": "bob",\n    "n": 2,\n    "g": "a"\n  },\n  {\n    "name": "alice",\n    "n": 4,\n    "g": "b"\n  },\n  {\n    "name": "carol",\n    "n": 3,\n    "g": "a"\n  }\n]\n';
  await output(['to', 'json'], input, expected);
  const file = await run(['to', 'json', '-o', '/rows.json'], input);
  assert.equal(file.exitCode, 0, file.stderr);
  assert.equal(file.stdout, '');
  assert.equal(new TextDecoder().decode(await readFuseFile(file.fs, '/rows.json')), expected);
  await output(['to', 'json'], 'name,n,g\n', '[]\n');
  await output(['to', 'json', '--omit'], 'a,b\n,\n', '[\n  {}\n]\n');
  for (const format of ['jsonl', 'ndjson']) {
    await output(['to', format], input, '{"name":"bob","n":2,"g":"a"}\n{"name":"alice","n":4,"g":"b"}\n{"name":"carol","n":3,"g":"a"}\n');
  }
  const size = encoder.encode(expected).length;
  const exact = await run(['to', 'json'], input, {}, { maxOutputBytes: size });
  assert.equal(exact.exitCode, 0, exact.stderr);
  assert.equal(exact.stdout, expected);
  const limited = await run(['to', 'json'], input, {}, { maxOutputBytes: size - 1 });
  assert.equal(limited.exitCode, 1);
  assert.ok(limited.bytes.length <= size - 1);
});

// Contracts documented by medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
test('compressed CSV retains delimiter inference and ordinary CSV behavior', async () => {
  await output(['select', 'name', '/data.tsv.gz'], '', 'name\nAda\n', { '/data.tsv.gz': gzipSync(encoder.encode('name\tn\nAda\t2\n')) });
  await output(['select', 'name'], 'name,n\nAda,2\n', 'name\nAda\n');
  const failed = await run(['count', '/data.csv.gz'], '', { '/data.csv.gz': gzipSync(encoder.encode('a\n' + '1\n'.repeat(100))) }, { maxInputBytes: 50 });
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /maxInputBytes/);
});

for (const [extension, input, expected] of [
  ['cdx', ' CDX N b a\nurl 2020 original\n', 'N,b,a\nurl,2020,original\n'],
  ['vcf', '##fileformat=VCFv4.2\n#CHROM\tPOS\n1\t42\n', '#CHROM,POS\n1,42\n'],
  ['gtf', '# metadata\nchr1\tgene\n', 'chr1,gene\n'],
  ['gff2', '# metadata\nchr1\tgene\n', 'chr1,gene\n'],
  ['sam', '@HD\tVN:1.6\nr1\t0\n', 'r1,0\n'],
  ['bed', 'track name=x\nbrowser position chr1\nchr1\t0\t10\n', 'chr1,0,10\n'],
  ['mtx', '%%MatrixMarket matrix coordinate real general\n% comment\n2 2 1\n1 2 3\n', '2,2,1\n1,2,3\n'],
  ['jsonl', '{"a":1}\n{"a":2}\n', '"{""a"":1}"\n"{""a"":2}"\n'],
] as const) test(`CSV-adjacent ${extension} input`, async () => {
  await output(['select', '*', `/data.${extension}`], '', expected, { [`/data.${extension}`]: input });
});

test('JSON root, nested model, sampling and map column names', async () => {
  await output(['from', '-f', 'json', '--root', '_.data[0].rows', '--model', '{"name":"username","data":{"age":"age"}}'], '{"data":[{"rows":[{"name":"Ada","data":{"age":34}}]}]}', 'username,age\nAda,34\n');
  await output(['from', '-f', 'json', '--sample-size', '1'], '[{"a":1},{"b":2}]', 'a\n1\n""\n');
  await output(['from', '-f', 'json', '--sample-size', '-1'], '[{"a":1},{"b":2}]', 'a,b\n1,\n,2\n');
  await output(['from', '-f', 'json', '--key-column', 'name', '--value-column', 'n'], '{"a":1}', 'name,n\na,1\n');
  await output(['to', 'json', '--strings', 'id'], 'id,n\n001,2\n', '[\n  {\n    "id": "001",\n    "n": 2\n  }\n]\n');
});

// Recorded from medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
for (const [name, format, input, expected] of [
  ['late keys', 'json', '[{"b":2},{"a":1}]', 'a,b\n,2\n1,\n'],
  ['ordered keys', 'json', '[{"a":1},{"b":2}]', 'a,b\n1,\n,2\n'],
  ['single record', 'json', '[{"b":2,"a":1}]', 'a,b\n1,2\n'],
  ['nested keys', 'json', '[{"z":{"b":2}},{"z":{"a":1}}]', 'z.a,z.b\n,2\n1,\n'],
  ['JSON Lines', 'jsonl', '{"b":2}\n{"a":1}\n', 'a,b\n,2\n1,\n'],
] as const) test(`from --sort-keys sorts the complete schema: ${name}`, async () => {
  await output(['from', '-f', format, '--sort-keys'], input, expected);
});

test('from --sort-keys keeps leaves before nested groups at each depth', async () => {
  await output(['from', '-f', 'json', '--sort-keys'],
    '[{"b":{"a":{"x":1}},"a":{"z":2}},{"z":3,"b":{"z":4},"a":{"b":5}}]',
    'z,a.b,a.z,b.z,b.a.x\n,,2,,1\n3,5,,4,\n');
});

test('from --sort-keys respects the sampled schema', async () => {
  const input = '[{"b":2},{"a":1}]';
  await output(['from', '-f', 'json', '--sort-keys', '--sample-size', '1'], input, 'b\n2\n""\n');
  await output(['from', '-f', 'json', '--sort-keys', '--sample-size', '-1'], input, 'a,b\n,2\n1,\n');
  await output(['from', '-f', 'ndjson', '--sort-keys', '--sample-size', '-1'],
    '{"z":{"b":2}}\n{"z":{"a":1}}\n', 'z.a,z.b\n,2\n1,\n');
  const rows = [...Array<unknown>(64).fill({ b: 2 }), { a: 1 }];
  await output(['from', '-f', 'json', '--sort-keys'], JSON.stringify(rows), 'b\n' + '2\n'.repeat(64) + '""\n');
});

test('from preserves discovery order without --sort-keys and explicit model order with it', async () => {
  await output(['from', '-f', 'json'], '[{"b":2},{"a":1}]', 'b,a\n2,\n,1\n');
  await output(['from', '-f', 'json'], '[{"z":{"b":2}},{"z":{"a":1}}]', 'z.b,z.a\n2,\n,1\n');
  for (const flags of [[], ['--sort-keys']]) {
    await output(['from', '-f', 'json', '--model', '{"z":{"b":"first","a":"second"},"a":"last"}', ...flags],
      '[{"a":3,"z":{"a":1,"b":2}}]', 'first,second,last\n2,1,3\n');
  }
});

// Integer bytes recorded against medialab/xan 807eac771c03d94fb27811d6bd9837e5dc69543e.
for (const format of ['json', 'jsonl', 'ndjson']) {
  for (const [literal, expected] of [
    ['9007199254740993', '9007199254740993'],
    ['-9007199254740993', '-9007199254740993'],
    ['9223372036854775807', '9223372036854775807'],
    ['-9223372036854775808', '-9223372036854775808'],
    ['9007199254740991', '9007199254740991'],
    ['42', '42'],
    ['1.25', '1.25'],
    ['-1.25', '-1.25'],
    ['1.25e2', '125'],
    ['"9007199254740993"', '9007199254740993'],
    ['"-9223372036854775808"', '-9223372036854775808'],
  ]) test(`${format} import preserves ${literal} with and without root/model extraction`, async () => {
    const row = `{"n":${literal}}`;
    await output(['from', '-f', format], format === 'json' ? `[${row}]` : row + '\n', `n\n${expected}\n`);
    const nested = format === 'json' ? `{"data":[${row}]}` : `{"data":${row}}\n`;
    await output(['from', '-f', format, '--root', 'data', '--model', '{"n":"number"}'], nested, `number\n${expected}\n`);
  });
}

test('TOML, Markdown and text inputs use their documented options', async () => {
  await output(['from', '-f', 'toml', '--root', 'people'], '[[people]]\nname="Ada"\nn=2\n', 'name,n\nAda,2\n');
  await output(['from', '-f', 'md', '--nth-table', '-1', '-D', ';'], '| old |\n| --- |\n| x |\n\n| name | n |\n| --- | --- |\n| Ada | 2 |\n', 'name;n\nAda;2\n');
  await output(['from', '-f', 'txt', '-c', 'name'], 'Ada\nBob\n', 'name\nAda\nBob\n');
  await output(['to', 'txt', '-s', 'name'], 'name,n\nAda,2\n', 'Ada\n');
});

for (const bookType of ['xls', 'xlsb', 'xlsx', 'ods'] as const) test(`spreadsheet ${bookType} input and sheet selection`, async () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['other'], ['x']]), 'First');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['name', 'n'], ['Ada', 2]]), 'Data');
  const bytes = new Uint8Array(XLSX.write(book, { type: 'array', bookType }));
  await output(['from', '-f', bookType, '--sheet-name', 'Data'], bytes, 'name,n\nAda,2\n');
  await output(['from', '-f', bookType, '--list-sheets'], bytes, 'First\nData\n');
});

test('NPY matrix and XLSX export are binary and round-trip through virtual files', async () => {
  for (const format of ['npy', 'xlsx']) {
    const result = await run(['to', format, '-o', `/result.${format}`], 'a,b\n1,2\n3,4\n');
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, '');
    const bytes = await readFuseFile(result.fs, `/result.${format}`);
    await output(['from', '-f', format], bytes, format === 'npy' ? 'dim_0,dim_1\n1,2\n3,4\n' : 'a,b\n1,2\n3,4\n');
  }
});

test('HTML, Markdown and LaTeX tables escape cells', async () => {
  const html = await run(['to', 'html'], 'name,n\na&<b>,2\n');
  assert.equal(html.exitCode, 0, html.stderr);
  assert.match(html.stdout, /<td>a&amp;&lt;b&gt;<\/td>/);
  await output(['to', 'md'], 'name,n\nAda,2\n', '| name | n   |\n| ---- | --: |\n| Ada  | 2   |\n');
  const latex = await run(['to', 'latex', '--caption', 'People'], 'name,n\na_b,2\n');
  assert.equal(latex.exitCode, 0, latex.stderr);
  assert.ok(latex.stdout.includes('a\\_b'));
  assert.ok(latex.stdout.includes('\\caption{People}'));
});

test('Zstandard frames and compressed JSON use the underlying extension', async () => {
  // Zstandard single-segment frame containing the raw block "a\n1\n".
  const zstd = Uint8Array.of(40, 181, 47, 253, 32, 4, 33, 0, 0, 97, 10, 49, 10);
  await output(['count', '/a.csv.zst'], '', '1\n', { '/a.csv.zst': zstd });
  await output(['from', '/rows.json.gz'], '', 'a\n1\n', { '/rows.json.gz': gzipSync(encoder.encode('[{"a":1}]')) });
  const invalid = await run(['count', '/bad.csv.gz'], '', { '/bad.csv.gz': Uint8Array.of(1, 2, 3) });
  assert.equal(invalid.exitCode, 1);
  assert.match(invalid.stderr, /compressed input/);
  const corrupt = gzipSync(encoder.encode('a\n1\n'));
  corrupt[corrupt.length - 8] = corrupt[corrupt.length - 8]! ^ 1;
  assert.equal((await run(['count', '/bad.csv.gz'], '', { '/bad.csv.gz': corrupt })).exitCode, 1);
});

test('conversion cancellation preserves the caller reason and borrowed stdin ownership', async () => {
  const controller = new AbortController(), reason = new Error('cancel conversion');
  let closed = false;
  const values = createCommandArguments(['from', '-f', 'json']);
  const stdin = (async function* () {
    try { yield encoder.encode('[{"a":1}'); controller.abort(reason); yield encoder.encode(']'); }
    finally { closed = true; }
  })();
  await assert.rejects(async () => createXanCommand().execute({
    command: 'xan', args: values.args, argumentValues: values, cwd: '/', env: {},
    fs: createMemoryFuseFileSystem(), signal: controller.signal,
    stdin,
    stdout: { async write() {} }, stderr: { async write() {} },
  }), error => error === reason);
  assert.equal(closed, false);
  await stdin.return();
  assert.equal(closed, true);
});

test('compressed input keeps source exceptions distinct from codec diagnostics', async () => {
  const reason = new Error('reader failed');
  const source = { async *[Symbol.asyncIterator]() { yield new Uint8Array(); throw reason; } };
  await assert.rejects(async () => {
    for await (const chunk of decompress(source, '/data.csv.gz', new Budget(defaultLimits, new AbortController().signal))) assert.equal(chunk.length, 0);
  }, error => error === reason);
});

test('tar lists text entries without extracting paths into the filesystem', async () => {
  const archive = new Uint8Array(2048);
  const field = (offset: number, value: string) => archive.set(encoder.encode(value), offset);
  field(0, '../outside.txt'); field(100, '0000644\0'); field(108, '0000000\0'); field(116, '0000000\0');
  field(124, '00000000002\0'); field(136, '00000000000\0'); field(148, '        '); field(156, '0'); field(257, 'ustar\0');
  field(148, archive.subarray(0, 512).reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ');
  field(512, 'Hi');
  await output(['from', '-f', 'tar'], archive, 'path,size,content\n../outside.txt,2,Hi\n');
  const result = await run(['from', '-f', 'tar'], archive);
  await assert.rejects(readFuseFile(result.fs, '/outside.txt'));
});

test('conversion budgets and invalid options fail without altering input files', async () => {
  for (const [args, input, limits] of [
    [['from', '-f', 'json', '--model', '{"a":1}'], '[{"a":1}]', {}],
    [['from', '-f', 'json', '--root', 'missing'], '[{"a":1}]', {}],
    [['from', '-f', 'json', '--sample-size', '0'], '[{"a":1}]', {}],
    [['to', 'npy', '--dtype', 'i32'], 'a\n1\n', {}],
    [['to', 'txt'], 'a,b\n1,2\n', {}],
    [['to', 'json'], 'a\n1\n', { maxRetainedBytes: 64 }],
    [['from', '-f', 'json'], '[{"a":"long"}]', { maxCellBytes: 2 }],
    [['from', '-f', 'parquet'], parquet, { maxRecords: 2 }],
  ] as [string[], string | Uint8Array, Partial<XanLimits>][]) {
    const result = await run(args, input, {}, limits);
    assert.equal(result.exitCode, 1, args.join(' '));
  }
  const result = await run(['from', '/input.json', '-o', '/input.json'], '', { '/input.json': '[{"a":1}]' });
  assert.equal(result.exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(result.fs, '/input.json')), '[{"a":1}]');
});

test('discarded format metadata shares the invocation input budget across files', async () => {
  const vcf = '##description=' + 'x'.repeat(40) + '\n#CHROM\tPOS\n';
  const result = await run(['headers', '/a.vcf', '/b.vcf'], '', { '/a.vcf': vcf, '/b.vcf': vcf }, { maxInputBytes: 100 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maxInputBytes/);
});

test('JSON sampling preserves late text, big integers, and nested extraction', async () => {
  await output(['to', 'json', '--sample-size', '1'], 'n\n2\ntext\n', '[\n  {\n    "n": 2\n  },\n  {\n    "n": "text"\n  }\n]\n');
  await output(['to', 'json'], 'id\n9007199254740993\n', '[\n  {\n    "id": "9007199254740993"\n  }\n]\n');
  await output(['from', '-f', 'ndjson', '--root', '["data"]', '--sort-keys'], '{"data":{"b":2,"nested":{"a":1}}}\n', 'b,nested.a\n2,1\n');
});

// Apache parquet-testing/data/alltypes_plain.parquet (Apache-2.0), eight rows.
const parquet = Uint8Array.from(atob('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'), ch => ch.charCodeAt(0));
test('Parquet decodes selected columns and validates row groups', async () => {
  await output(['from', '-f', 'parquet', '-s', 'id,string_col'], parquet, 'id,string_col\n4,0\n5,1\n6,0\n7,1\n2,0\n3,1\n0,0\n1,1\n');
  const failed = await run(['from', '-f', 'parquet', '--row-group-index', '1'], parquet);
  assert.equal(failed.exitCode, 1);
  assert.match(failed.stderr, /row-group-index/);
});

// Recorded with PyArrow 22.0.0: id=['a','b','c','d'], stamp=int64 values
// [1709210096123, -1, 0, None] (ms), [1709210096123456, -1, 0, None] (us),
// [1709210096123456789, -1, 0, None] (ns), cast to timestamp(unit, tz='UTC').
// pq.write_table(..., row_group_size=2, compression='zstd', version='2.6',
//                use_dictionary=False/True); each file round-trips in PyArrow.
for (const [unit, positive, negative] of [
  ['ms', '2024-02-29T12:34:56.123Z', '1969-12-31T23:59:59.999Z'],
  ['us', '2024-02-29T12:34:56.123456Z', '1969-12-31T23:59:59.999999Z'],
  ['ns', '2024-02-29T12:34:56.123456789Z', '1969-12-31T23:59:59.999999999Z'],
] as const) for (const dictionary of ['False', 'True']) {
  test(`Parquet retains exact ${unit} timestamps with dictionary=${dictionary}`, async () => {
    const input = readFileSync(new URL(`./fixtures/timestamp-${unit}-${dictionary}.parquet`, import.meta.url));
    const epoch = '1970-01-01T00:00:00.000Z';
    const firstGroup = `a,${positive}\nb,${negative}\n`, lastGroup = `c,${epoch}\nd,\n`;
    for (const [flags, expected] of [
      [[], `id,stamp\n${firstGroup}${lastGroup}`],
      [['-s', 'stamp'], `stamp\n${positive}\n${negative}\n${epoch}\n""\n`],
      [['--row-group-index', '0'], `id,stamp\n${firstGroup}`],
      [['--row-group-index', '1'], `id,stamp\n${lastGroup}`],
      [['--row-group-index', '0', '-s', 'stamp'], `stamp\n${positive}\n${negative}\n`],
    ] as [string[], string][]) {
      const result = await run(['from', ...flags, '/timestamps.parquet'], '', { '/timestamps.parquet': input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      assert.equal(result.stdout, expected);
      assert.deepEqual(await readFuseFile(result.fs, '/timestamps.parquet'), new Uint8Array(input));
    }
    const limited = await run(['from', '-f', 'parquet'], input, {}, { maxCellBytes: positive.length - 1 });
    assert.equal(limited.exitCode, 1);
    assert.match(limited.stderr, /maxCellBytes/);
  });
}

// PyArrow 22.0.0 date32 and UTC timestamp(us/ns), Zstandard, Parquet 2.6.
// Dates: 2024-02-29, 1969-12-31, 1970-01-01, null; timestamps: the same
// [1709210096123, -1, 0, null] epoch milliseconds stored in both finer units.
test('Parquet dates and timestamps at whole milliseconds retain their ISO spelling', async () => {
  const input = readFileSync(new URL('./fixtures/timestamp-controls.parquet', import.meta.url));
  await output(['from', '-f', 'parquet'], input,
    'date,micro,nano\n' +
    '2024-02-29T00:00:00.000Z,2024-02-29T12:34:56.123Z,2024-02-29T12:34:56.123Z\n' +
    '1969-12-31T00:00:00.000Z,1969-12-31T23:59:59.999Z,1969-12-31T23:59:59.999Z\n' +
    '1970-01-01T00:00:00.000Z,1970-01-01T00:00:00.000Z,1970-01-01T00:00:00.000Z\n' +
    ',,\n');
});
