import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { builtinModules } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { readFuseFile, writeFuseFile } from '@poe-code/safe-fs/runtime-core';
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


test('consumer-bundled ExcelJS Node streaming writer preserves file-backed images, XLSX parts and Unicode rows', async () => {
  const name = 'exceljs/lib/stream/xlsx/workbook-writer';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a2ioAAAAASUVORK5CYII=', 'base64');
  const { outputFiles } = await build({
    stdin: { contents: `module.exports = require(${JSON.stringify(name)})`, resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'], define: { 'process.env.NODE_ENV': '"production"' },
  });
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    await writeFuseFile(fs, '/background.png', png);
    const result = await createNodeCommand({
      limits: { operations: 10000 },
      libraries: [{ [name]: async () => ({ source: outputFiles[0]!.text, names: [] }) }],
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        const WorkbookWriter = require('exceljs/lib/stream/xlsx/workbook-writer');
        const book = new WorkbookWriter({filename:'/streamed.xlsx',useStyles:true,useSharedStrings:true});
        const sheet = book.addWorksheet('Report');
        sheet.columns = [{header:'Name',key:'name',width:20},{header:'Amount',key:'amount',width:12}];
        sheet.getRow(1).font = {bold:true};
        sheet.addBackgroundImage(book.addImage({filename:'/background.png',extension:'png'}));
        for(let i=0;i<100;i++) sheet.addRow({name:'café 😀 '+i,amount:i+0.5}).commit();
        await book.commit();
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const bytes = await readFuseFile(fs, '/streamed.xlsx');
    const entries = readZipArchiveEntries(bytes);
    for (const [name, content] of entries) assert.ok(content.length > 0, name);
    const image = [...entries].find(([name]) => name.startsWith('xl/media/'));
    assert.ok(image, 'missing background image');
    assert.deepEqual(image[1], new Uint8Array(png));
    const text = (name: string) => new TextDecoder().decode(entries.get(name));
    assert.match(text('xl/worksheets/sheet1.xml'), /<v>99.5<\/v>/);
    assert.match(text('xl/sharedStrings.xml'), /café 😀 99/);
    const { default: ExcelJS } = await import('exceljs');
    const reopened = new ExcelJS.Workbook();
    await reopened.xlsx.load(bytes);
    const sheet = reopened.getWorksheet('Report')!;
    assert.equal(sheet.rowCount, 101);
    assert.equal(sheet.getCell('A1').font.bold, true);
    for (let i = 0; i < 100; i++) {
      assert.equal(sheet.getCell('A' + (i + 2)).value, 'café 😀 ' + i);
      assert.equal(sheet.getCell('B' + (i + 2)).value, i + 0.5);
    }
  } finally { await fs.destroy(); }
});


test('consumer-bundled full ExcelJS Node entry writes and reads virtual XLSX paths', async () => {
  const { outputFiles } = await build({
    stdin: { contents: 'module.exports = require("exceljs")', resolveDir: fileURLToPath(new URL('..', import.meta.url)) },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'es2022', minify: true,
    external: [...builtinModules, 'node:*'], define: { 'process.env.NODE_ENV': '"production"' },
  });
  const fs = createMemoryFuseFileSystem();
  let stderr = '';
  try {
    const result = await createNodeCommand({
      limits: { operations: 10000 },
      libraries: [{ exceljs: async () => ({ source: outputFiles[0]!.text, names: [] }) }],
    }).execute({
      command: 'node', args: ['--input-type=module', '-e', `
        import ExcelJS from 'exceljs';
        const book = new ExcelJS.Workbook(); const sheet = book.addWorksheet('Report');
        sheet.addRow(['Name','Value']); sheet.addRow(['café 😀',42]);
        sheet.getCell('B3').value = {formula:'B2*2',result:84};
        await book.xlsx.writeFile('/report.xlsx');
        const reopened = new ExcelJS.Workbook(); await reopened.xlsx.readFile('/report.xlsx');
        const restored = reopened.getWorksheet('Report');
        if(restored.getCell('A2').value !== 'café 😀' || restored.getCell('B3').value.result !== 84 ||
           restored.getCell('B3').value.formula !== 'B2*2') throw new Error('XLSX path roundtrip failed');
      `], fs, cwd: '/', env: {}, signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, 0, stderr);
    const { default: ExcelJS } = await import('exceljs');
    const reopened = new ExcelJS.Workbook(); await reopened.xlsx.load(await readFuseFile(fs, '/report.xlsx'));
    assert.equal(reopened.getWorksheet('Report')!.getCell('A2').value, 'café 😀');
    assert.equal(reopened.getWorksheet('Report')!.getCell('B3').result, 84);
  } finally { await fs.destroy(); }
});
