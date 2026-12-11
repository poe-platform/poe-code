import { expect, it } from 'vitest';
import { createEngine, defaultSsconvertLimits, type CapabilityContext } from '@poe-code/spreadsheet-engine';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs/core';
import { createQuotaFuseFileSystem } from '@poe-code/safe-fs/fs/quota';
import { createZipCodec } from '@poe-code/office-package';
import { readXlsx } from './xlsx.js';

it('reads every populated numeric cell with bounded working-file growth', async () => {
  const signal = new AbortController().signal;
  const context: CapabilityContext = { signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: 'C', timezone: 'UTC' } };
  const ns = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rows = 500, columns = 13;
  const parts = {
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${ns}" xmlns:r="${rel}"><sheets><sheet name="Data" sheetId="1" r:id="sheet"/></sheets></workbook>`,
    'xl/styles.xml': `<styleSheet xmlns="${ns}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders><cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellXfs></styleSheet>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="sheet" Type="${rel}/worksheet" Target="sheet.xml"/><Relationship Id="styles" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/sheet.xml': `<worksheet xmlns="${ns}"><sheetData>` + Array.from({ length: rows }, (_, row) =>
      `<row r="${row + 1}">` + Array.from({ length: columns }, (_, column) =>
        `<c r="${String.fromCharCode(65 + column)}${row + 1}" t="n"><v>${row * columns + column}</v></c>`).join('') + '</row>').join('') + '</sheetData></worksheet>'
  };
  const zip = createZipCodec(), limits = { maxArchiveBytes: Infinity, maxEntryBytes: Infinity, maxTotalBytes: Infinity,
    maxMembers: Infinity, maxPathBytes: Infinity, maxDepth: Infinity, maxPaxBytes: Infinity, maxTextBytes: Infinity, chunkSize: 16384 };
  const entries = [];
  for (const [name, text] of Object.entries(parts)) entries.push(await zip.makeZipEntry(name, new TextEncoder().encode(text),
    { modified: new Date(0), mode: 0o100644, directory: false, symlink: false, compression: 'deflate' }, limits, signal));
  const bytes = await zip.writeZipArchive({ entries, comment: new Uint8Array() }, limits, signal);
  const memory = createMemoryFuseFileSystem();
  const quota = createQuotaFuseFileSystem(memory, { maxOpenFiles: 32, maxFileBytes: 100 * 1024 * 1024 });
  let highWater = 0;
  const fs = { ...quota, async write(...args: Parameters<NonNullable<typeof quota.write>>) {
    const count = await quota.write!(...args);
    highWater = Math.max(highWater, Number(args[2]) + count);
    return count;
  } };
  const engine = createEngine({ workingFiles: { fs, directory: '/', cacheBytes: 16384 }, codecs: [{
    id: 'xlsx', description: '', extensions: [], async readSource(source, ctx) {
      const imported = await readXlsx(source, ctx, true);
      if (!('metadata' in imported)) throw Error('expected streamed workbook');
      let count = 0;
      for await (const cell of imported.cells(imported.metadata.sheets[0]!.id)) {
        expect([cell.row, cell.column, cell.value]).toEqual([
          Math.floor(count / columns), count % columns, { kind: 'number', value: count }
        ]);
        count++;
      }
      expect(count).toBe(rows * columns);
      return { sheets: [] };
    }
  }] });
  try {
    await engine.readWorkbook({ kind: 'range', source: { size: bytes.length,
      async read(position, maximum) { return bytes.subarray(position, position + maximum); }
    } }, { importType: 'xlsx' }, { signal: context.signal });
    expect(highWater).toBeGreaterThan(0);
    expect(highWater).toBeLessThan(16 * 1024 * 1024);
  } finally {
    await engine.dispose();
    expect(await readFuseDirectory(memory, '/')).toEqual([]);
    await quota.destroy?.();
    await memory.destroy?.();
  }
});
