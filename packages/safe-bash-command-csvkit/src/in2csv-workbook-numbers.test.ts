import { expect, test } from 'vitest';
import { Volume } from 'memfs';
import { strToU8, zipSync } from 'fflate';
import { execute, run, defaultLimits } from './engine.js';
import { OwnedArguments } from './argv.js';
import { utf8Codec } from './codecs/utf8.js';
import type { CsvkitContext } from './contracts.js';

// Stored XML distinguishes Python integers from floats, even at the same value.
const numbers = [
  ['0.000012345', '1.2345e-05', '0.000012345'],
  ['1e-7', '1e-07', '1E-7'],
  ['1e16', '1e+16', '1E+16'],
  ['2.5', '2.5', '2.5'],
  ['0.0001', '0.0001', '0.0001'],
  ['1e15', '1000000000000000.0', '1000000000000000.0'],
  ['-1e-7', '-1e-07', '-1E-7'],
  ['-1e16', '-1e+16', '-1E+16'],
  ['1.234567890123457e19', '1.234567890123457e+19', '1.234567890123457E+19'],
  ['10000000000000000', '10000000000000000', '10000000000000000'],
  ['12345678901234567890', '12345678901234567890', '12345678901234567890'],
  ['2', '2', '2'],
  ['2.0', '2.0', '2.0'],
  ['-0.0', '-0.0', '-0.0'],
  ['0.3333333333333333', '0.3333333333333333', '0.3333333333333333'],
] as const;

for (const sdk of [false, true]) for (const mode of ['mixed', 'no-inference', 'numeric', 'write-sheets'] as const) {
  test(`XLSX Python numeric text: ${mode} (${sdk ? 'SDK' : 'argv'})`, async () => {
    const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const mixed = mode === 'mixed' || mode === 'write-sheets';
    const cells = numbers.map(([raw]) => `<c t="n"><v>${raw}</v></c>`);
    if (mixed) cells.push('<c t="inlineStr"><is><t>pending</t></is></c>');
    const parts = {
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/book.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      'xl/book.xml': `<workbook xmlns="${namespace}" xmlns:r="${relations}"><sheets><sheet name="Readings" r:id="data"/></sheets></workbook>`,
      'xl/_rels/book.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="data" Type="${relations}/worksheet" Target="worksheets/readings.xml"/></Relationships>`,
      'xl/worksheets/readings.xml': `<worksheet xmlns="${namespace}"><sheetData><row r="1"><c t="inlineStr"><is><t>reading</t></is></c></row>${cells.map((cell, i) => `<row r="${i + 2}">${cell}</row>`).join('')}</sheetData></worksheet>`
    };
    const source = zipSync(Object.fromEntries(Object.entries(parts).map(([name, text]) => [name, strToU8(text)])));
    const volume = new Volume(); volume.mkdirSync('/work'); volume.writeFileSync('/work/readings.xlsx', source);
    let stdout = '', stderr = '';
    const argv = [...(mode === 'no-inference' ? ['-I'] : []), ...(mode === 'write-sheets' ? ['--write-sheets', '-'] : []), 'readings.xlsx'];
    const context: CsvkitContext = {
      argv: new OwnedArguments(argv.map(value => new TextEncoder().encode(value)), defaultLimits), cwd: '/work',
      fs: { readFile: async path => Uint8Array.from(volume.readFileSync(path) as Buffer),
        writeFile: async (path, bytes) => { volume.writeFileSync(path, bytes); } },
      stdin: { async *[Symbol.asyncIterator]() {} }, stdinIsDefault: false,
      stdout: { write: async bytes => { stdout += new TextDecoder().decode(bytes); } },
      stderr: { write: async bytes => { stderr += new TextDecoder().decode(bytes); } },
      codecs: [utf8Codec], compression: [], databases: [], env: {},
      locale: { profile: 'C', timezone: 'UTC', formatNumber: String }, clock: { now: () => 0 },
      terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
      limits: defaultLimits, signal: new AbortController().signal, registerCleanup() {}
    };
    const status = sdk ? await run({ command: 'in2csv', settings: {
      filetype: 'xlsx', input_path: 'readings.xlsx', no_inference: mode === 'no-inference',
      write_sheets: mode === 'write-sheets' ? '-' : null
    } }, context) : await execute('in2csv', context);
    const expected = ['reading', ...numbers.map(row => row[mode === 'numeric' ? 2 : 1]), ...(mixed ? ['pending'] : []), ''].join('\n');
    expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
    if (mode === 'write-sheets') {
      expect(volume.readFileSync('/work/readings_0.csv', 'utf8')).toBe(expected);
    }
    expect(stdout).toBe(expected);
    expect(volume.readFileSync('/work/readings.xlsx')).toEqual(Buffer.from(source));
  });
}
