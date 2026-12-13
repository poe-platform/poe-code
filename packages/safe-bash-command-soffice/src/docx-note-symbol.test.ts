import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import recorded from "./fixtures/docx-note-symbol/wasm.json" with {type: "json"};
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Metrics recorded from LibreOffice WASM 24.8.8 / converter 2.7.2, source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Advances allow one twip.
const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) { assert.deepEqual(output, previous); return []; }
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs).flat();
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const symbol of ["unicode", "font"] as const)
it(`retains ${kind} symbol custom labels (${symbol}, ${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-symbol/note-custom-next-${kind}-symbol-${symbol}.docx`, import.meta.url)));
  const glyphs = await convert(input, route);
  const text = glyphs.map(g => g.unicode).join("");
  const expected = recorded.find(value => value.id === `note-custom-next-${kind}-symbol-${symbol}`)!;
  assert.equal(text, expected.text);
  assert.ok(Math.abs(glyphs[7]!.baselineY - glyphs[0]!.baselineY - expected.referenceRise) < 0.01);
  assert.ok(Math.abs(glyphs[8]!.matrix[4] - glyphs[7]!.matrix[4] - expected.referenceAdvance) < 0.06);
  assert.equal(glyphs[7]!.fontName, expected.font);
  assert.equal(glyphs[7]!.fontSize, expected.referenceSize);
  assert.equal(glyphs[8]!.unicode, "a");
  assert.equal(glyphs[8]!.fontSize, 12);
  assert.equal(glyphs[8]!.baselineY, glyphs[0]!.baselineY);
  assert.ok(text.includes("Before 1after."), text);
  const label = glyphs[text.indexOf("Before Abc") - 1]!;
  assert.equal(label.unicode, glyphs[7]!.unicode);
  assert.equal(label.fontName, glyphs[7]!.fontName);
  assert.equal(label.fontSize, expected.labelSize);
  const next = glyphs[text.indexOf("Before Abc")]!;
  assert.ok(Math.abs(label.baselineY - next.baselineY - expected.labelRise) < 0.01);
  assert.ok(Math.abs(next.matrix[4] - label.matrix[4] - expected.labelAdvance) < 0.06);
  if (symbol === "unicode") assert.equal(label.unicode, "*");
});

function changedSymbol(kind: "footnote" | "endnote", symbol: string) {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-symbol/note-custom-next-${kind}-symbol-unicode.docx`, import.meta.url))));
  const document = new TextDecoder().decode(entries.get("word/document.xml")!);
  assert.ok(document.includes('<w:sym w:font="Arial" w:char="002A"/>'));
  entries.set("word/document.xml", encode(document.replace('<w:sym w:font="Arial" w:char="002A"/>', symbol)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
for (const kind of ["footnote", "endnote"] as const) {
  it(`${kind} Arial symbol matches the literal asterisk in text and geometry`, async () => {
    const symbol = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-symbol/note-custom-next-${kind}-symbol-unicode.docx`, import.meta.url)));
    assert.deepEqual(await convert(symbol, "sync"), await convert(changedSymbol(kind, "<w:t>*</w:t>"), "sync"));
  });
  for (const route of ["command", "sync"] as const)
  it(`${kind} symbol font stays on the marker when prose follows in the same run (${route})`, async () => {
    const glyphs = await convert(changedSymbol(kind, '<w:sym w:font="Symbol" w:char="F02A"/><w:t>X</w:t>'), route);
    assert.equal(glyphs[7]!.fontName, "OpenSymbol");
    assert.equal(glyphs[8]!.unicode, "X");
    assert.equal(glyphs[8]!.fontName, "LiberationSans");
    assert.equal(glyphs[8]!.fontSize, 12);
    assert.equal(glyphs[8]!.baselineY, glyphs[0]!.baselineY);
  });
  for (const route of ["command", "file", "async", "sync"] as const)
  for (const symbol of ["", '<w:sym w:font="UnknownSymbol" w:char="F02A"/>', '<w:sym w:font="Arial" w:char="xyz"/>'])
  it(`${kind} invalid symbol does not consume following prose and preserves output (${symbol}, ${route})`, async () => {
    await convert(changedSymbol(kind, symbol), route, false);
  });
}
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage", "cancel publication", "output limit"] as const)
it(`${kind} symbol labels retain bounded storage and atomic output (${failure})`, async t => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-symbol/note-custom-next-${kind}-symbol-font.docx`, import.meta.url))), fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let reads = 0, writes = 0;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++;
    return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw stopped;
    return write.call(this, position, bytes);
  });
  const publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) { if (failure === "cancel publication") controller.abort(stopped); yield bytes; }
    })(), options);
    const operation = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 10} : {}}).execute({fs, cwd: "/", signal: controller.signal, command: "soffice", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") { assert.equal((await operation()).exitCode, 0); assert.ok(reads > 0 && writes > 0); }
    else {
      if (failure === "storage") { assert.equal((await operation()).exitCode, 1); assert.equal(writes, 8); }
      else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
