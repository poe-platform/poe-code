import assert from "node:assert/strict";
import { test } from "node:test";
import { createBiffWriter } from "@poe-code/spreadsheet-format-xls/biff";
import { readCfb } from "@poe-code/spreadsheet-format-xls/biff-binary";
import { writeCfb } from "@poe-code/spreadsheet-format-xls/biff-write-binary";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { readZipArchiveEntries, createSofficeCommand, runSofficeCli } from "./index.js";

for (const route of ['bytes', 'command']) test(`XLS trailing padding through ${route}`, async () => {
  const context = { signal: new AbortController().signal, own() {}, environment: { env: {}, locale: 'C', timezone: 'UTC' },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 5, operations: 100 } };
  const original = await createBiffWriter(8)({ sheets: [{ id: 's', name: 'Data', cells: [
    { row: 0, column: 0, value: { kind: 'string', value: 'kept' } },
    { row: 1, column: 0, value: { kind: 'number', value: 42 } }
  ] }] }, [], context);
  const streams = new Map(readCfb(original, context)), workbook = streams.get('Workbook')!;
  const outputs = new Map<string, Uint8Array>();
  for (const tail of [[], [0], [0, 0], [0, 0, 0], [0, 0, 0, 0], [1], [10, 0, 0]]) {
    streams.set('Workbook', Uint8Array.from([...workbook, ...tail]));
    const input = writeCfb(streams, context);
    for (const format of ['csv', 'xlsx', 'html', 'pdf']) {
      const path = `/input.${format}`, sentinel = new TextEncoder().encode('existing destination');
      const files = new Map([['/input.xls', input], [path, sentinel]]), fs = createMemoryFuseFileSystem();
      for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
      const args = ['--headless', '--convert-to', format, '/input.xls'];
      const result = route === 'bytes' ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
        command: 'soffice', cwd: '/', env: {}, fs, ...createCommandArguments(args), signal: context.signal,
        stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} }
      });
      const output = route === 'bytes' ? files.get(path)! : await readFuseFile(fs, path);
      if (tail.some(byte => byte !== 0)) {
        assert.equal(result.exitCode, 1); assert.deepEqual(output, sentinel);
      } else {
        assert.equal(result.exitCode, 0, `${format}: ${tail.length} padding bytes`);
        if (!tail.length) outputs.set(format, output);
        else assert.deepEqual(format === "xlsx" ? readZipArchiveEntries(output) : output,
          format === "xlsx" ? readZipArchiveEntries(outputs.get(format)!) : outputs.get(format));
        if (format === 'csv') assert.equal(new TextDecoder().decode(output), 'kept\n42\n');
      }
      assert.deepEqual(route === 'bytes' ? files.get('/input.xls') : await readFuseFile(fs, '/input.xls'), input);
    }
  }
});
