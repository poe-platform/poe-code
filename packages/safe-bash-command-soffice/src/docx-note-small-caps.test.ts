import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} small-caps conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-smallcaps/smallCaps-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(" Tf\n")) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("small-caps storage failed");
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
      assert.ok(injected, "small-caps paint was reached");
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

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-note-smallcaps/${name}.docx`, import.meta.url)));
// Compact glyph recordings from LibreOffice WASM 24.8.8, converter 2.7.2.
const reference = JSON.parse(await readFile(new URL("./fixtures/docx-note-smallcaps/wasm.json", import.meta.url), "utf8")) as Record<string, [string, number, number, number][]>;
for (const route of ["command", "sync", "async"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const variant of route === "command" || route === "sync" ? ["plain", "direct", "off", "inherited", "reset", "small"] : ["direct"])
it(`preserves ${kind} small caps ${variant} (${route})`, async () => {
  const name = `smallCaps-context-next-${kind}-${variant}`;
  const pdf = await convert(await fixture(name), route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  const start = text.lastIndexOf("Before"), end = text.indexOf("After") + 5;
  assert.ok(start > 0 && end > start);
  const target = glyphs.slice(start, end), expected = reference[name]!;
  assert.deepEqual(target.map(g => [g.unicode, Math.round(g.fontSize * 1000) / 1000]), expected.map(g => g.slice(0, 2)));
  for (const [index, glyph] of target.entries()) {
    assert.ok(Math.abs(glyph.matrix[4]! - target[0]!.matrix[4]! - expected[index]![2]) < 0.15, `glyph ${index} advance`);
    assert.equal(glyph.baselineY, target[0]!.baselineY, "small capitals keep the original baseline");
  }
  if (variant !== "small") {
    const plain = await convert(await fixture(`smallCaps-context-next-${kind}-plain`), route);
    const control = plain.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => g.baselineY), control.map(g => g.baselineY), "paragraph heights stay unchanged");
    assert.deepEqual(glyphs.slice(0, start), control.slice(0, start), "body and note label stay unchanged");
  }
});
for (const route of ["command", "sync"] as const) it(`preserves the body small-caps control (${route})`, async () => {
  const pdf = await convert(await fixture("smallCaps-context-next-body-direct"), route);
  const expected = reference["smallCaps-context-next-body-direct"]!;
  const target = pdf.getPage(0).evaluateDisplayList().glyphs.slice(0, expected.length);
  assert.deepEqual(target.map(g => [g.unicode, Math.round(g.fontSize * 1000) / 1000]), expected.map(g => g.slice(0, 2)));
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, size: number, properties = "") => `<w:r><w:rPr><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function note(kind: "footnote" | "endnote", body: string, width = 4600) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}"/><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${body}</w:p><w:p>${run("Next", 12)}</w:p></w:${kind}></w:${kind}s>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} wraps small caps with painted sizes and Unicode expansion (${route})`, async () => {
  const text = "Ww éß ẞ ".repeat(5);
  const inputs = [note(kind, run(text, 20, "<w:smallCaps/>") + run("Tail", 12)),
    note(kind, [...text].map(char => run(char.replaceAll("ß", "ẞ").toUpperCase(), char === char.toUpperCase() ? 20 : 16)).join("") + run("Tail", 12))];
  const outputs = [];
  for (const input of inputs) {
    const pdf = await convert(input, route);
    outputs.push(Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix.map(value => Number(value.toFixed(9))), Number(g.baselineY.toFixed(9))])));
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} lowercase-only small caps retains its paragraph height (${route})`, async () => {
  const outputs = [];
  for (const properties of ["<w:smallCaps/>", ""]) {
    const pdf = await convert(note(kind, run("xyz", 24, properties), 12240), route);
    outputs.push(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY));
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
