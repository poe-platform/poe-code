import { expect, test } from 'vitest';
import { Volume } from 'memfs';
import { utils, write } from '@e965/xlsx';
import { execute, run, defaultLimits } from './engine.js';
import { OwnedArguments } from './argv.js';
import { utf8Codec } from './codecs/utf8.js';
import type { CsvkitContext } from './contracts.js';

for (const sdk of [false, true]) for (const locale of ['en_US', 'de_DE']) {
  for (const mode of ['infer', 'no-inference', 'write-sheets'] as const) {
    test(`XLSX native numbers retain decimals with ${locale}, ${mode} (${sdk ? 'SDK' : 'argv'})`, async () => {
      const sheet = utils.aoa_to_sheet([
        ['item', 'price', 'share', 'localized', 'mixed', 'date', 'mixedNumeric'],
        ['widget', 1.5, 0.25, '1,5', 1.5, 45292, 1.5],
        ['gadget', 1234.75, 0.5, '1.234,75', 'pending', 45293, '1.234,75'],
        ['bolt', 3, 1, '3', 3, 45294, 3]
      ]);
      for (const address of ['F2', 'F3', 'F4']) sheet[address]!.z = 'yyyy-mm-dd';
      const book = utils.book_new(); utils.book_append_sheet(book, sheet, 'Prices');
      const source = write(book, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
      const volume = new Volume(); volume.mkdirSync('/work'); volume.writeFileSync('/work/prices.xlsx', source);
      let stdout = '', stderr = '';
      const argv = ['-L', locale, ...(mode === 'no-inference' ? ['-I'] : []),
        ...(mode === 'write-sheets' ? ['--write-sheets', '-'] : []), 'prices.xlsx'];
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
        filetype: 'xlsx', input_path: 'prices.xlsx', locale, no_inference: mode === 'no-inference',
        write_sheets: mode === 'write-sheets' ? '-' : null
      } }, context) : await execute('in2csv', context);
      const localized = mode === 'no-inference' ? ['"1,5"', '"1.234,75"'] :
        locale === 'de_DE' ? ['1.5', '1234.75'] : ['15', '1.23475'];
      const expected = 'item,price,share,localized,mixed,date,mixedNumeric\n' +
        `widget,1.5,0.25,${localized[0]},1.5,2024-01-01,1.5\n` +
        `gadget,1234.75,0.5,${localized[1]},pending,2024-01-02,${localized[1]}\n` +
        'bolt,3,1,3,3,2024-01-03,3\n';
      expect({ status, stderr }).toEqual({ status: 0, stderr: '' });
      if (mode === 'write-sheets') {
        expect(volume.readFileSync('/work/prices_0.csv', 'utf8')).toBe(expected);
      }
      expect(stdout).toBe(expected);
      expect(volume.readFileSync('/work/prices.xlsx')).toEqual(source);
    });
  }
}
