import { build } from "esbuild";
import { expect, it } from "vitest";
import { runInNewContext } from "node:vm";

it("loads the built soffice command in a browser without Node platform initialization", async () => {
  const result = await build({
    stdin: {
      contents: 'import { createSofficeCommand } from "safe-bash-command-soffice"; globalThis.command = createSofficeCommand();',
      resolveDir: process.cwd()
    },
    bundle: true, platform: "browser", format: "iife", write: false,
    conditions: ["browser"], metafile: true, logLevel: "silent"
  });
  expect(Object.values(result.metafile!.outputs).flatMap(output => output.imports)).toEqual([]);
  const context = { atob, btoa, TextEncoder, TextDecoder, Uint8Array, AbortController, AbortSignal, command: undefined };
  runInNewContext(result.outputFiles[0]!.text, context);
  expect(context.command).toMatchObject({ name: "soffice", execute: expect.any(Function) });
});

it("loads only selected font tables when the built package runs in Bun", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  await promisify(execFile)("bun", ["--smol", "--eval", `
    const assert = require('node:assert/strict');
    const api = await import('./dist/index.js');
    const loaded = () => Object.keys(require.cache).filter(name => name.startsWith(process.cwd() + '/dist/'));
    const unused = ['pdfa-cjk-data.js', 'docx-caladea-font-data.js', 'docx-noto-sans-font-data.js', 'calc-mono-font-data.js'];
    for (const name of unused) assert.ok(!loaded().some(file => file.endsWith('/' + name)), name);
    const files = new Map([['/a.txt', new TextEncoder().encode('hello\\n')]]);
    let result = api.runSofficeCliSync(['--convert-to', 'docx', '/a.txt'], files);
    assert.equal(result.exitCode, 0, result.stderr);
    result = api.runSofficeCliSync(['--convert-to', 'pdf:writer_pdf_Export:{"SelectPdfVersion":1}', '/a.docx'], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(files.get('/a.pdf').length > 0);
    for (const name of unused) assert.ok(!loaded().some(file => file.endsWith('/' + name)), name);
    assert.ok(loaded().some(file => file.endsWith('/pptx-carlito-font-data.js')));
    const {fontTables} = await import('#font-tables');
    assert.strictEqual(fontTables.pptxCarlitoFontData, fontTables.pptxCarlitoFontData);
  `], {cwd: new URL("../packages/safe-bash-command-soffice", import.meta.url), timeout: 30000});
});

it("keeps PDF, HTML and CSV formula modules unloaded until spreadsheet output needs them", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  await promisify(execFile)("bun", ["--smol", "--eval", `
    const assert = require('node:assert/strict');
    const { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } = await import('@poe-code/safe-fs/core');
    const { createCommandArguments } = await import('safe-bash-contracts/command');
    const { createSofficeCommand } = await import('./dist/command.js');
    const fs = createMemoryFuseFileSystem();
    const encode = text => new TextEncoder().encode(text);
    const loaded = name => Object.keys(require.cache).some(file => file === process.cwd() + '/dist/' + name + '.js');
    const unused = () => {
      for (const name of ['retained-pdf', 'calc-pdf', 'html', 'spreadsheet', 'xlsx-sheets', 'csv-formulas'])
        assert.equal(loaded(name), false, name + ' loaded before it was needed');
    };
    const convert = async (path, format) => {
      let stderr = '';
      const result = await createSofficeCommand().execute({
        command: 'soffice', cwd: '/', env: {}, fs,
        ...createCommandArguments(['--convert-to', format, path]),
        signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
    };
    try {
      await writeFuseFile(fs, '/input.csv', encode('Label,Value\\nA & B,42\\n'));
      await convert('/input.csv', 'xlsx');
      unused();
      await convert('/input.xlsx', 'csv');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input.csv')), 'Label,Value\\nA & B,42\\n');
      unused();
      await convert('/input.xlsx', 'html');
      assert.ok(loaded('xlsx-sheets'));
      assert.equal(loaded('retained-pdf'), false);
      assert.equal(loaded('html'), false);
      assert.equal(loaded('csv-formulas'), false);
      assert.ok(new TextDecoder().decode(await readFuseFile(fs, '/input.html')).includes('A &amp; B'));
      await writeFuseFile(fs, '/formula.csv', encode('=1+2\\n'));
      await convert('/formula.csv', 'xlsx');
      assert.ok(loaded('csv-formulas'));
      assert.equal(loaded('retained-pdf'), false);
      await convert('/input.csv', 'pdf');
      assert.ok(loaded('retained-pdf'));
      assert.ok((await readFuseFile(fs, '/input.pdf')).length > 0);
    } finally { await fs.destroy(); }
  `], {cwd: new URL("../packages/safe-bash-command-soffice", import.meta.url), timeout: 30000});
});

it("reads compiled office text and styles before loading layout helpers", async () => {
  const { execFile } = await import("node:child_process");
  const { promisify } = await import("node:util");
  await promisify(execFile)("bun", ["--smol", "--eval", `
    const assert = require('node:assert/strict');
    const { createMemoryFuseFileSystem } = await import('@poe-code/safe-fs/core');
    const { PagedStorage } = await import('@poe-code/safe-fs/storage');
    const { RetainedOfficeBlocks } = await import('./dist/retained-office-blocks.js');
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const storage = new PagedStorage({fs, cwd: '/', env: {}, signal: controller.signal}, 1);
    const blocks = new RetainedOfficeBlocks(storage, controller.signal);
    try {
      const text = new TextEncoder().encode('plain styled text');
      const position = await storage.append(text);
      const bytes = new Uint8Array(240), view = new DataView(bytes.buffer);
      view.setFloat64(8, 6); view.setFloat64(72, 12);
      view.setFloat64(120, 6); view.setFloat64(128, text.length - 6); view.setFloat64(192, 12);
      await blocks.paragraph({position, size: text.length}, false,
        {position: await storage.append(bytes), size: bytes.length});
      let restored = '';
      for await (const chunk of blocks.streamBlock(blocks.snapshot(), 0)) restored += new TextDecoder().decode(chunk);
      assert.equal(restored, 'plain styled text');
      const styles = [];
      for await (const style of blocks.styles(blocks.snapshot(), 0)) styles.push(style);
      assert.deepEqual(styles.map(({start, length, size}) => ({start, length, size})),
        [{start: 0, length: 6, size: 12}, {start: 6, length: text.length - 6, size: 12}]);
      assert.equal(await blocks.pageNumberFormatAt(blocks.snapshot(), 0), undefined);
      assert.equal((await blocks.pageSizeAt(blocks.snapshot(), 0)).width, 612);
      for (const name of ['docx-run-size', 'docx-character-rotation', 'docx-small-caps', 'docx-math',
        'docx-bidi', 'docx-cell-lines', 'docx-font-height', 'docx-page-size'])
        assert.ok(!Object.keys(require.cache).some(file => file === process.cwd() + '/dist/' + name + '.js'), name);
      const reason = new Error('cancel styles');
      controller.abort(reason);
      await assert.rejects(blocks.styles(blocks.snapshot(), 0).next(), error => error === reason);
    } finally { await storage.close(); await fs.destroy(); }
  `], {cwd: new URL("../packages/safe-bash-command-soffice", import.meta.url), timeout: 30000});
});
