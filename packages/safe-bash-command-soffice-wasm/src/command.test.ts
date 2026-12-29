import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
import { toByteSource } from 'safe-bash-contracts';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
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

for (const name of ['report', 'annual report', 'résumé', 'draft -> final', 'a -> b -> c', 'line\nbreak', 'line\nError: filename']) {
  test(`conversion preserves filename ${JSON.stringify(name)} and finishes after writing output`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = new TextEncoder().encode('{\\rtf1\\ansi Audit hello.}');
    try {
      await mkdirFusePath(fs, '/work');
      await writeFuseFile(fs, `/work/${name}.rtf`, input);
      const result = await execute(['--convert-to', 'txt:Text', `${name}.rtf`],
        { limits: { timeoutMs: 8000 } }, { fs, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } });
      // Native LibreOffice writes a UTF-8 BOM and a trailing newline.
      assert.deepEqual(await readFuseFile(fs, `/work/${name}.txt`), new TextEncoder().encode('\uFEFFAudit hello.\n'));
      assert.deepEqual(await readFuseFile(fs, `/work/${name}.rtf`), input);
      assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => new TextDecoder().decode(entry.name)).sort(),
        [`${name}.rtf`, `${name}.txt`].sort());
      assert.equal(result.exitCode, 0, result.stderr);
    } finally { await fs.destroy(); }
  });
}

test('separator filenames preserve batch overwrites, output directories and missing-input failures', async () => {
  const fs = createMemoryFuseFileSystem();
  const directory = '/work/out -> final\nrésumé';
  const inputs = ['a/shared -> final.rtf', 'line\nbreak.rtf', 'b/shared -> final.rtf'];
  try {
    for (const path of ['/work/a', '/work/b', directory]) await mkdirFusePath(fs, path, { recursive: true });
    for (const [index, name] of inputs.entries()) {
      await writeFuseFile(fs, '/work/' + name, new TextEncoder().encode(`{\\rtf1\\ansi Document ${index}.}`));
    }
    for (const operands of [inputs, ['missing.rtf', ...inputs], [...inputs, 'missing.rtf']]) {
      await writeFuseFile(fs, directory + '/shared -> final.txt', new TextEncoder().encode('old output'));
      const result = await execute(['--convert-to', 'txt:Text', '--outdir', directory, ...operands],
        { limits: { timeoutMs: 8000 } }, { fs, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } });
      assert.deepEqual(await readFuseFile(fs, directory + '/shared -> final.txt'), new TextEncoder().encode('\uFEFFDocument 2.\n'));
      assert.deepEqual(await readFuseFile(fs, directory + '/line\nbreak.txt'), new TextEncoder().encode('\uFEFFDocument 1.\n'));
      assert.equal(result.exitCode, operands.includes('missing.rtf') ? 1 : 0, result.stderr);
      assert.ok(!result.stderr.includes('deadline'), result.stderr);
      assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => new TextDecoder().decode(entry.name)).sort(),
        ['a', 'b', 'line\nbreak.rtf', 'out -> final\nrésumé']);
      for (const [index, name] of inputs.entries()) {
        assert.deepEqual(await readFuseFile(fs, '/work/' + name), new TextEncoder().encode(`{\\rtf1\\ansi Document ${index}.}`));
      }
    }
  } finally { await fs.destroy(); }
});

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

test('Calc exports its generated XLSX to SpreadsheetML and completes cleanup', { timeout: 130000 }, async () => {
  const fs = createMemoryFuseFileSystem();
  const input = strToU8('Name,Amount,Note\nAlice,12.5,"first\nsecond"\nZoë,-3,"has, comma"\n');
  let reserved = 0;
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/invoice.csv', input);
    const context = { fs, signal: AbortSignal.timeout(130000),
      env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } },
    };
    const xlsx = await execute(['--infilter=Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,0',
      '--convert-to', 'xlsx', 'invoice.csv'], {}, context);
    assert.equal(xlsx.exitCode, 0, xlsx.stderr);
    const workbook = await readFuseFile(fs, '/work/invoice.xlsx');
    const result = await execute(['--headless', '--convert-to', 'xml:MS Excel 2003 XML', 'invoice.xlsx'], {}, context);
    assert.equal(result.exitCode, 0, result.stderr);
    const xml = strFromU8(await readFuseFile(fs, '/work/invoice.xml'));
    assert.match(xml, /<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"/);
    assert.match(xml, /<\/Workbook>\s*$/);
    const rows = [...xml.matchAll(/<Row\b[^>]*>(.*?)<\/Row>/gs)].map(row =>
      [...row[1]!.matchAll(/<Data ss:Type="([^"]+)"[^>]*>(.*?)<\/Data>/gs)].map(cell => [cell[1], cell[2]]))
      .filter(row => row.length);
    assert.deepEqual(rows, [
      [['String', 'Name'], ['String', 'Amount'], ['String', 'Note']],
      [['String', 'Alice'], ['Number', '12.5'], ['String', 'first\nsecond']],
      [['String', 'Zoë'], ['Number', '-3'], ['String', 'has, comma']],
    ]);
    assert.deepEqual(await readFuseFile(fs, '/work/invoice.csv'), input);
    assert.deepEqual(await readFuseFile(fs, '/work/invoice.xlsx'), workbook);
    assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => strFromU8(entry.name)).sort(),
      ['invoice.csv', 'invoice.xlsx', 'invoice.xml']);
    assert.equal(reserved, 0);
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

const book = zipSync({
  mimetype: strToU8('application/vnd.oasis.opendocument.spreadsheet'),
  'content.xml': strToU8(`<?xml version="1.0" encoding="UTF-8"?>
<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"
  xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"
  xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" office:version="1.2">
  <office:body><office:spreadsheet>
    <table:table table:name="First"><table:table-row>
      <table:table-cell office:value-type="string"><text:p>Alpha</text:p></table:table-cell>
      <table:table-cell office:value-type="float" office:value="12"><text:p>12</text:p></table:table-cell>
    </table:table-row></table:table>
    <table:table table:name="Second"><table:table-row>
      <table:table-cell office:value-type="string"><text:p>Beta</text:p></table:table-cell>
      <table:table-cell office:value-type="float" office:value="34"><text:p>34</text:p></table:table-cell>
    </table:table-row></table:table>
  </office:spreadsheet></office:body>
</office:document-content>`),
  'META-INF/manifest.xml': strToU8(`<?xml version="1.0"?>
<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">
  <manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.spreadsheet"/>
  <manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>
</manifest:manifest>`),
}, { level: 0 });

for (const { name, input, sheets } of [
  { name: 'simple.csv', input: strToU8('Name,Value\nAlpha,42\n'), sheets: [
    { name: 'simple', rows: [[['String', 'Name'], ['String', 'Value']], [['String', 'Alpha'], ['Number', '42']]] },
  ] },
  { name: 'book.ods', input: book, sheets: [
    { name: 'First', rows: [[['String', 'Alpha'], ['Number', '12']]] },
    { name: 'Second', rows: [[['String', 'Beta'], ['Number', '34']]] },
  ] },
]) {
  test(`Calc exports ${name} to SpreadsheetML with sheet names and typed cells`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await mkdirFusePath(fs, '/work');
      await writeFuseFile(fs, '/work/' + name, input);
      const result = await execute(['--headless', '--convert-to', 'xml:MS Excel 2003 XML', name], {}, {
        fs, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } },
      });
      assert.equal(result.exitCode, 0, result.stderr);
      const output = name.replace(/\.[^.]+$/, '.xml');
      const xml = strFromU8(await readFuseFile(fs, '/work/' + output));
      assert.match(xml, /<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"/);
      assert.match(xml, /xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"/);
      assert.deepEqual([...xml.matchAll(/<ss:Worksheet ss:Name="([^"]+)"[^>]*>(.*?)<\/ss:Worksheet>/gs)].map(sheet => ({
        name: sheet[1],
        rows: [...sheet[2]!.matchAll(/<Row\b[^>]*>(.*?)<\/Row>/gs)].map(row =>
          [...row[1]!.matchAll(/<Data ss:Type="([^"]+)"[^>]*>(.*?)<\/Data>/gs)].map(cell => [cell[1], cell[2]])),
      })), sheets);
      assert.deepEqual(await readFuseFile(fs, '/work/' + name), input, 'input unchanged');
      assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => strFromU8(entry.name)).sort(),
        [name, output].sort(), 'output present and scratch retired');
      assert.equal(reserved, 0, 'memory reservations released');
    } finally { await fs.destroy(); }
  });
}

for (const selection of [0, -1, 2]) {
  for (const inputs of [['book.ods'], ['book.ods', 'other.ods'], ['missing.ods', 'book.ods', 'other.ods']]) {
    test(`CSV sheet selection ${selection} completes for ${inputs.join(', ')}`, async () => {
      const fs = createMemoryFuseFileSystem();
      try {
        await mkdirFusePath(fs, '/work');
        const present = inputs.filter(input => input !== 'missing.ods');
        for (const input of present) await writeFuseFile(fs, '/work/' + input, book);
        const result = await execute(['--convert-to',
          `csv:Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,true,false,false,${selection}`, ...inputs],
        { limits: { timeoutMs: 8000 } }, { fs, env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' } });
        const expected = [...present];
        for (const input of present) {
          assert.deepEqual(await readFuseFile(fs, '/work/' + input), book, 'input unchanged');
          const outputs = selection === 0 ? [['.csv', 'Alpha,12\n']]
            : selection === 2 ? [['-Second.csv', 'Beta,34\n']]
            : [['-First.csv', 'Alpha,12\n'], ['-Second.csv', 'Beta,34\n']];
          for (const [suffix, contents] of outputs) {
            const name = input.slice(0, -4) + suffix;
            expected.push(name);
            assert.equal(strFromU8(await readFuseFile(fs, '/work/' + name)), contents);
          }
        }
        assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => strFromU8(entry.name)).sort(), expected.sort(), 'all outputs present and scratch retired');
        assert.equal(result.exitCode, inputs.includes('missing.ods') ? 1 : 0, result.stderr);
        assert.ok(!result.stderr.includes('deadline'), result.stderr);
        if (inputs.includes('missing.ods')) assert.match(result.stderr, /source file could not be loaded/);
      } finally { await fs.destroy(); }
    });
  }
}

test('missing input fails promptly', async () => {
  const missing = await execute(['--convert-to', 'pdf', 'missing.rtf'], { limits: { timeoutMs: 3000 } });
  assert.equal(missing.exitCode, 1);
  assert.ok(missing.stderr.includes('source file could not be loaded'), missing.stderr);
  assert.ok(!missing.stderr.includes('deadline'), missing.stderr);
});

test('CSV export errors finish without waiting for unwritten targets', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/work');
    await writeFuseFile(fs, '/work/table.csv', strToU8('Alpha,12\n'));
    await writeFuseFile(fs, '/work/blocked', strToU8('not a directory'));
    const result = await execute(['--convert-to', 'csv', '--outdir', 'blocked', 'table.csv'],
      { limits: { timeoutMs: 3000 } }, { fs });
    assert.equal(result.exitCode, 1, result.stderr);
    assert.match(result.stderr, /Error: Please verify input parameters/);
    assert.ok(!result.stderr.includes('deadline'), result.stderr);
    assert.deepEqual((await readFuseDirectory(fs, '/work')).map(entry => strFromU8(entry.name)).sort(), ['blocked', 'table.csv']);
  } finally { await fs.destroy(); }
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
