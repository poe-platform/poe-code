import assert from 'node:assert/strict';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile } from '@poe-code/safe-fs/runtime-core';
import { readZipArchiveEntries } from '@poe-code/office-package/zip-sync';
import { createNodeCommand } from './commands/node/index.js';

test('consumer-bundled ExcelJS writes and reloads an XLSX with formatting, formulas and merges', async () => {
  const { outputFiles } = await build({
    stdin: { contents: 'module.exports = require("exceljs")', resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'browser', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'], define: { 'process.env.NODE_ENV': '"production"' },
  });
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({ libraries: [{ exceljs: async () => ({ source: outputFiles[0]!.text, names: [] }) }] }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import ExcelJS from 'exceljs'; import fs from 'node:fs';
        const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('Report');
        sheet.addRow(['Name','Value']); sheet.addRow(['café 😀',42]);
        sheet.getCell('B3').value = {formula:'B2*2',result:84};
        sheet.getCell('A1').font = {bold:true,color:{argb:'FF336699'}};
        sheet.mergeCells('A5:B5'); sheet.getCell('A5').value = 'Merged';
        fs.writeFileSync('/report.xlsx', await book.xlsx.writeBuffer());
        const reopened = new ExcelJS.Workbook(); await reopened.xlsx.load(fs.readFileSync('/report.xlsx'));
        const restored = reopened.getWorksheet('Report');
        if(restored.getCell('A2').value !== 'café 😀' || restored.getCell('B3').value.result !== 84 ||
           restored.getCell('B3').value.formula !== 'B2*2' || restored.getCell('A1').font.bold !== true ||
           restored.getCell('B5').master.address !== 'A5') throw new Error('XLSX roundtrip failed');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const entries = readZipArchiveEntries(await readFuseFile(fs, '/report.xlsx'));
    const text = (name: string) => new TextDecoder().decode(entries.get(name));
    assert.match(text('xl/worksheets/sheet1.xml'), /<f>B2\*2<\/f><v>84<\/v>/);
    assert.match(text('xl/worksheets/sheet1.xml'), /mergeCell ref="A5:B5"/);
    assert.match(text('xl/sharedStrings.xml'), /café 😀/);
    assert.match(text('xl/styles.xml'), /FF336699/);
  } finally { await fs.destroy(); }
});
