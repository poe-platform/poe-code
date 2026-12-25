import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { strFromU8, unzipSync } from 'fflate';
import { createSofficeCommand, createSofficeCommands, preloadSofficeWasm } from '../dist/index.js';

before(() => preloadSofficeWasm(new URL('../dist/runtime/', import.meta.url)));

test('actual LibreOffice converts RTF to PDF and DOCX using supplied SafeFS', async () => {
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/hello.rtf', new TextEncoder().encode('{\\rtf1\\ansi Hello from real LibreOffice.\\par Second paragraph.}'));
    for (const format of ['pdf', 'docx']) {
      const result = await createSofficeCommand().execute({ command: 'soffice', args: ['--headless', '--convert-to', format, 'hello.rtf'], fs,
        cwd: '/work', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(15000),
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } } });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const bytes = await readFuseFile(fs, '/work/hello.' + format);
      assert.ok(bytes.length > 1000);
      assert.equal(new TextDecoder().decode(bytes.subarray(0, format === 'pdf' ? 5 : 2)), format === 'pdf' ? '%PDF-' : 'PK');
    }
    const roundtrip = await execute(['--convert-to', 'txt:Text', 'hello.docx'], {}, { fs });
    assert.equal(roundtrip.exitCode, 0, roundtrip.stderr);
    const text = new TextDecoder().decode(await readFuseFile(fs, '/work/hello.txt'));
    assert.ok(text.includes('Hello from real LibreOffice.') && text.includes('Second paragraph.'), text);
    assert.ok(Buffer.concat(stdout).toString().includes('writer_pdf_Export'));
    assert.deepEqual(createSofficeCommands().map(command => command.name), ['soffice', 'libreoffice']);
  } finally { await fs.destroy(); }
});

async function execute(args: string[], options: Parameters<typeof createSofficeCommand>[0] = {},
  changes: Partial<Parameters<ReturnType<typeof createSofficeCommand>['execute']>[0]> = {}) {
  const fs = changes.fs ?? createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  await mkdirFusePath(fs, '/work', { recursive: true });
  const context = { command: 'soffice', args, fs, cwd: '/work', env: {}, stdin: toByteSource(''), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } }, ...changes };
  try {
    const result = await createSofficeCommand(options).execute(context);
    return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
  } finally { if (!changes.fs) await fs.destroy(); }
}

test('native version and help exit without a conversion', async () => {
  const version = await execute(['--version'], { limits: { timeoutMs: 2000 } });
  assert.equal(version.exitCode, 0, version.stderr);
  assert.ok(version.stdout.includes('LibreOffice'));
  const help = await execute(['--help'], { limits: { timeoutMs: 2000 } });
  assert.equal(help.exitCode, 0, help.stderr);
  assert.ok(help.stdout.includes('--convert-to'));
});

test('Calc converts CSV to XLSX and back through native import/export filters', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work'); await mkdirFusePath(fs, '/work/result');
    await writeFuseFile(fs, '/work/table.csv', new TextEncoder().encode('Name,Value\n"hello, world",42\nUnicode,7\n'));
    const xlsx = await execute(['--convert-to', 'xlsx', 'table.csv'], {}, { fs });
    assert.equal(xlsx.exitCode, 0, xlsx.stderr);
    const csv = await execute(['--convert-to', 'csv', '--outdir', 'result', 'table.xlsx'], {}, { fs });
    assert.equal(csv.exitCode, 0, csv.stderr);
    const output = new TextDecoder().decode(await readFuseFile(fs, '/work/result/table.csv'));
    assert.ok(output.includes('"hello, world",42'), output);
    assert.ok(output.includes('Unicode,7'), output);
  } finally { await fs.destroy(); }
});

test('Calc imports SpreadsheetML stylesheets and preserves XLSX cells', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await mkdirFusePath(fs, '/work/out');
    await writeFuseFile(fs, '/work/sheet.xml', new TextEncoder().encode(`<?xml version="1.0"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
  <Styles><Style ss:ID="date"><NumberFormat ss:Format="yyyy-mm-dd"/></Style></Styles>
  <Worksheet ss:Name="Data"><Table>
    <Row>
      <Cell><Data ss:Type="String">Café &amp; tea</Data></Cell>
      <Cell><Data ss:Type="Number">42.5</Data></Cell>
      <Cell ss:Formula="=RC[-1]+2"><Data ss:Type="Number">44.5</Data></Cell>
      <Cell ss:StyleID="date"><Data ss:Type="DateTime">2020-02-29T00:00:00.000</Data></Cell>
    </Row>
    <Row><Cell ss:MergeAcross="1"><Data ss:Type="String">Merged</Data></Cell></Row>
  </Table></Worksheet>
</Workbook>`));
    const result = await execute(['--headless', '--infilter=MS Excel 2003 XML', '--convert-to',
      'xlsx:Calc MS Excel 2007 XML', '--outdir', 'out', 'sheet.xml'], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    const files = unzipSync(await readFuseFile(fs, '/work/out/sheet.xlsx'));
    const sheet = strFromU8(files['xl/worksheets/sheet1.xml']!);
    const strings = strFromU8(files['xl/sharedStrings.xml']!);
    assert.match(strings, /<si><t[^>]*>Café &amp; tea<\/t><\/si>/);
    assert.match(sheet, /<c r="A1"[^>]* t="s"[^>]*><v>0<\/v><\/c>/);
    assert.match(sheet, /<c r="B1"[^>]*><v>42\.5<\/v><\/c>/);
    assert.match(sheet, /<c r="C1"[^>]*><f[^>]*>B1\+2<\/f><v>44\.5<\/v><\/c>/);
    assert.match(sheet, /<c r="D1"[^>]*><v>43890<\/v><\/c>/);
    assert.ok(sheet.includes('<mergeCell ref="A2:B2"/>'), sheet);
  } finally { await fs.destroy(); }
});

test('missing input fails promptly', async () => {
  const missing = await execute(['--convert-to', 'pdf', 'missing.rtf'], { limits: { timeoutMs: 3000 } });
  assert.equal(missing.exitCode, 1);
  assert.ok(missing.stderr.includes('source file could not be loaded'), missing.stderr);
  assert.ok(!missing.stderr.includes('deadline'), missing.stderr);
});

test('memory admission and cancellation preserve caller failures and release reservations', async () => {
  const denied = new Error('memory rejected');
  await assert.rejects(execute(['--version'], {}, { memoryBudget: { reserve() { throw denied; } } }), error => error === denied);
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error('cancel LibreOffice');
  let reserved = 0;
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/input.rtf', new TextEncoder().encode('{\\rtf1\\ansi Hello}'));
    await assert.rejects(execute(['--convert-to', 'pdf', 'input.rtf'], {}, { fs, signal: controller.signal,
      stdout: { async write() { controller.abort(cancelled); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    }), error => error === cancelled);
    assert.equal(reserved, 0);
    assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => new TextDecoder().decode(entry.name)), ['input.rtf']);
    assert.equal((await execute(['--convert-to', 'pdf', 'input.rtf'], {}, { fs })).exitCode, 0);
  } finally { await fs.destroy(); }
});

test('output and execution limits retire workers and release memory', async () => {
  for (const limits of [{ maxOutputBytes: 1 }, { timeoutMs: 1 }]) {
    let reserved = 0;
    const result = await execute(['--version'], { limits }, {
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
    });
    assert.equal(result.exitCode, 1);
    assert.equal(reserved, 0);
    assert.ok(result.stderr.includes(limits.timeoutMs ? 'deadline exceeded' : 'output limit exceeded'), result.stderr);
  }
});

test('input and file budgets stop conversion without leaking scratch files', async () => {
  for (const limits of [{ maxInputBytes: 1 }, { maxFileBytes: 1 }]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/work');
      await writeFuseFile(fs, '/work/input.rtf', new TextEncoder().encode('{\\rtf1\\ansi Hello}'));
      const result = await execute(['--convert-to', 'pdf', 'input.rtf'], { limits }, { fs });
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes(limits.maxInputBytes ? 'input limit exceeded' : 'file write limit exceeded'), result.stderr);
      assert.ok((await readFuseDirectory(fs, '/work')).every(entry => !new TextDecoder().decode(entry.name).startsWith('.soffice-')));
    } finally { await fs.destroy(); }
  }
});

test('caller execution and input budget failures propagate unchanged', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/input.rtf', new TextEncoder().encode('{\\rtf1\\ansi Hello}'));
    for (const kind of ['input', 'execution']) {
      const reason = new Error(kind + ' rejected'); let checks = 0, reserved = 0;
      await assert.rejects(execute(['--convert-to', 'pdf', 'input.rtf'], {}, { fs,
        ...(kind === 'input' ? { inputBudget: { maxBytes: 1, check() { throw reason; } } } : { checkBudget() { if (++checks > 3) throw reason; } }),
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      }), error => error === reason);
      assert.equal(reserved, 0);
    }
  } finally { await fs.destroy(); }
});

test('multiple inputs that share an output name complete after native overwrite', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work/a', { recursive: true });
    await mkdirFusePath(fs, '/work/b');
    for (const directory of ['a', 'b']) await writeFuseFile(fs, '/work/' + directory + '/same.rtf', new TextEncoder().encode('{\\rtf1\\ansi ' + directory + '}'));
    const result = await execute(['--convert-to', 'pdf', 'a/same.rtf', 'b/same.rtf'], {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout.split('using filter').length, 3);
    assert.ok((await readFuseFile(fs, '/work/same.pdf')).length > 1000);
  } finally { await fs.destroy(); }
});

test('mixed valid and missing inputs finish conversion and return failure', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/present.rtf', new TextEncoder().encode('{\\rtf1\\ansi Present input}'));
    const result = await execute(['--convert-to', 'pdf', 'missing.rtf', 'present.rtf'], { limits: { timeoutMs: 3000 } }, { fs });
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes('source file could not be loaded'), result.stderr);
    assert.ok(!result.stderr.includes('deadline'), result.stderr);
    assert.ok((await readFuseFile(fs, '/work/present.pdf')).length > 1000);
  } finally { await fs.destroy(); }
});

test('unsupported persistent CLI modes are rejected', async () => {
  const result = await execute(['--accept=socket,host=localhost,port=2002;urp;']);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes('Unsupported LibreOffice WASM option'), result.stderr);
});
