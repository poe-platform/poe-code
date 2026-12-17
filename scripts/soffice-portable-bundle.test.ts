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
