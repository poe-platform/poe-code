import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import {PagedStorage} from "@poe-code/safe-fs/storage";

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, tagged = false) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", tagged ? 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"type":"boolean","value":"true"}}' : "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}
const input = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-table-imprint/imprint-context-next-table-${name}.docx`, import.meta.url)));

// Fixtures recorded with LibreOffice WASM 24.8.8.0.0, converter 2.7.2.
for (const route of ["command", "async", "sync"] as const)
for (const name of ["plain", "direct", "off", "inherited", "reset", "small"])
it(`preserves table imprint ${name} (${route})`, async () => {
  const pdf = await convert(await input(name), route), display = pdf.getPage(0).evaluateDisplayList();
  const enabled = ["direct", "inherited", "small"].includes(name);
  assert.equal(pdf.pageCount, 1);
  const foreground = display.glyphs.filter(g => g.actualText !== "");
  const relief = display.glyphs.filter(g => g.actualText === "");
  assert.equal(foreground.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
  assert.equal(display.paths.length, 0);
  assert.equal(relief.length, enabled ? 5 : 0);
  const letters = foreground.filter(g => g.unicode === "H");
  for (const [index, glyph] of foreground.entries()) {
    assert.deepEqual(glyph.color, enabled && index >= 7 && index <= 11 ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
  }
  assert.ok(letters.every(g => g.fontSize === (name === "small" ? 12 : 24)));
  for (const [i, shadow] of relief.entries()) {
    const glyph = foreground[7 + i]!, path = shadow.outline!, mainOutline = glyph.outline!;
    assert.equal(shadow.unicode, glyph.unicode);
    assert.equal(shadow.charCode, glyph.charCode);
    assert.equal(shadow.fontName, glyph.fontName);
    assert.equal(shadow.fontSize, glyph.fontSize);
    assert.deepEqual(shadow.matrix.slice(0, 4), glyph.matrix.slice(0, 4));
    assert.ok(Math.abs(shadow.matrix[4] - glyph.matrix[4] + 0.3) < 1e-9);
    assert.ok(Math.abs(shadow.matrix[5] - glyph.matrix[5] - 0.3) < 1e-9);
    assert.deepEqual(shadow.color, {r: 0, g: 0, b: 0});
    assert.deepEqual(path.fillColor, shadow.unicode === " " ? undefined : {r: 0, g: 0, b: 0});
    assert.equal(path.segments.length, mainOutline.segments.length);
    for (const [j, point] of path.segments.entries()) {
      const main = mainOutline.segments[j]!;
      assert.equal(point.kind, main.kind);
      if ("x" in point && "x" in main) {
        assert.ok(Math.abs(point.x - main.x + 0.3) < 0.00001);
        assert.ok(Math.abs(point.y - main.y - 0.3) < 0.00001);
      }
    }
    assert.ok(display.operations!.findIndex(op => op.value === shadow) < display.operations!.findIndex(op => op.value === glyph));
  }
  if (enabled && name !== "small") {
    const plain = (await convert(await input("plain"), route)).getPage(0).evaluateDisplayList();
    const geometry = (glyphs: typeof display.glyphs) => glyphs.map(g => ({text: g.unicode, matrix: g.matrix, font: g.fontName, size: g.fontSize, outline: g.outline?.segments}));
    assert.deepEqual(geometry(foreground), geometry(plain.glyphs));
  }
});
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps table imprint conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-imprint/imprint-context-next-table-direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      // This small fixture can stay in the page cache; explicitly exercise spill storage.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("imprint storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "imprint paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
