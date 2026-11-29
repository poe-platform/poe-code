import { expect, test } from 'vitest';
import { Volume } from 'memfs';
import { strToU8, zipSync } from 'fflate';
import { execute, run, defaultLimits } from './engine.js';
import { OwnedArguments } from './argv.js';
import { utf8Codec } from './codecs/utf8.js';
import type { CsvkitContext } from './contracts.js';

for (const dimension of ['A1', 'A1:A1']) for (const sdk of [false, true]) {
  test(`in2csv exports an empty ${dimension} worksheet without inventing columns (${sdk ? 'SDK' : 'argv'})`, async () => {
    const namespace = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
    const relations = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
    const parts = {
      '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
      'xl/workbook.xml': `<workbook xmlns="${namespace}" xmlns:r="${relations}"><sheets><sheet name="Data" r:id="data"/><sheet name="Empty" r:id="empty"/></sheets></workbook>`,
      'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="data" Target="worksheets/data.xml"/><Relationship Id="empty" Target="worksheets/empty.xml"/></Relationships>`,
      'xl/worksheets/data.xml': `<worksheet xmlns="${namespace}"><dimension ref="A1:B2"/><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>k</t></is></c><c r="B1" t="inlineStr"><is><t>v</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>x</t></is></c><c r="B2" t="n"><v>2</v></c></row></sheetData></worksheet>`,
      'xl/worksheets/empty.xml': `<worksheet xmlns="${namespace}"><dimension ref="${dimension}"/><sheetData/></worksheet>`
    };
    const bytes = zipSync(Object.fromEntries(Object.entries(parts).map(([name, source]) => [name, strToU8(source)])));
    const volume = new Volume(); volume.mkdirSync('/work'); volume.writeFileSync('/work/book.xlsx', bytes);
    let stdout = '', stderr = '';
    const cleanups: (() => Promise<void>)[] = [];
    const context: CsvkitContext = {
      argv: new OwnedArguments(['--sheet', 'Empty', '--write-sheets', '-', '--use-sheet-names', 'book.xlsx'].map(value => strToU8(value)), defaultLimits),
      cwd: '/work', fs: {
        readFile: async path => Uint8Array.from(volume.readFileSync(path) as Buffer),
        writeFile: async (path, data) => { volume.writeFileSync(path, data); }
      },
      stdin: (async function* () {})(), stdinIsDefault: false,
      stdout: { write: async data => { stdout += new TextDecoder().decode(data); } },
      stderr: { write: async data => { stderr += new TextDecoder().decode(data); } },
      terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 },
      columnWarnings: { suppressWarnings: true }, env: {}, codecs: [utf8Codec], compression: [], databases: [],
      locale: { profile: 'C', timezone: 'UTC', formatNumber: String }, clock: { now: () => 0 },
      limits: defaultLimits, signal: new AbortController().signal, registerCleanup: cleanup => { cleanups.push(cleanup); }
    };
    try {
      const status = sdk ? await run({ command: 'in2csv', settings: {
        input_path: 'book.xlsx', sheet: 'Empty', write_sheets: '-', use_sheet_names: true
      } }, context) : await execute('in2csv', context);
      expect({ stdout, stderr, status }).toEqual({ stdout: '\n', stderr: '', status: 0 });
      expect(volume.readFileSync('/work/book_Empty.csv', 'utf8')).toBe('\n');
      expect(volume.readFileSync('/work/book_Data.csv', 'utf8')).toBe('k,v\nx,2\n');
      expect(volume.readFileSync('/work/book.xlsx')).toEqual(Buffer.from(bytes));
      const csv = stdout; stdout = '';
      const columnsStatus = await run({ command: 'csvcut', settings: { names_only: true } }, {
        ...context, stdin: (async function* () { yield strToU8(csv); })()
      });
      expect({ stdout, stderr, status: columnsStatus }).toEqual({ stdout: '', stderr: '', status: 0 });
    } finally { for (const cleanup of cleanups) await cleanup(); }
  });
}
