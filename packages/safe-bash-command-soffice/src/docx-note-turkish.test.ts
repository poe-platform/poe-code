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
import reference from "./fixtures/docx-note-turkish/wasm.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2) note glyphs: text, size, x, y, width.
for (const route of ["command", "sync", "async"] as const)
for (const sample of reference.filter(sample => route === "command" || route === "sync" || sample.name.endsWith("-direct")))
it(`honors ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-turkish/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  const start = text.lastIndexOf("Before"), end = text.indexOf("After", start) + 5;
  assert.ok(start > 0 && end > start);
  const actual = glyphs.slice(start, end), expected = sample.glyphs;
  assert.deepEqual(actual.map(g => [g.unicode, Math.round(g.fontSize * 1000) / 1000]), expected.map(g => [g[0], Math.round(Number(g[1]) * 1000) / 1000]));
  for (const [index, glyph] of actual.entries()) {
    const recorded = expected[index]!;
    assert.ok(Math.abs(glyph.matrix[4]! - Number(recorded[2])) < 0.3, `glyph ${index} x: ${glyph.matrix[4]} expected ${recorded[2]}`);
    assert.ok(Math.abs(glyph.baselineY - (792 - Number(recorded[3]))) < 0.15, `glyph ${index} y: ${glyph.baselineY} expected ${recorded[3]}`);
    assert.ok(Math.abs(glyph.advanceWidth - Number(recorded[4])) < 0.1, `glyph ${index} width`);
  }
});

for (const kind of ["footnote", "endnote"] as const)
for (const effect of ["caps", "smallCaps"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} Turkish ${effect} conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-turkish/story-locale-${kind}-${effect}-direct.docx`, import.meta.url)));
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

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, size: number, properties = "") => `<w:r><w:rPr><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function note(kind: "footnote" | "endnote", body: string) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="4600"/><w:pgMar w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${body}</w:p><w:p>${run("Next", 12)}</w:p></w:${kind}></w:${kind}s>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const effect of ["caps", "smallCaps"] as const)
it(`${kind} wraps Turkish ${effect} using painted letters and sizes (${route})`, async () => {
  const text = "i ı I İ ß ".repeat(5);
  const formatted = run(text, 20, `<w:${effect}/><w:lang w:val="tr-TR"/>`)
    + run("i ı I İ ", 20, `<w:${effect}/><w:lang w:val="en-US"/>`) + run("Tail", 12);
  const control = [...text].map(char => run(char.replaceAll("ß", "ẞ").toLocaleUpperCase("tr"), effect === "smallCaps" && ["i", "ı", "ß"].includes(char) ? 16 : 20)).join("")
    + [..."i ı I İ "].map(char => run(char.toUpperCase(), effect === "smallCaps" && ["i", "ı"].includes(char) ? 16 : 20)).join("") + run("Tail", 12);
  const geometry = (pdf: PdfDocument) => Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).evaluateDisplayList().glyphs.map(g => [g.unicode, g.fontSize, g.matrix.map((value, coordinate) => coordinate === 4 ? 0 : Number(value.toFixed(9))), Number(g.baselineY.toFixed(9))]));
  const actual = await convert(note(kind, formatted), route), expected = await convert(note(kind, control), route);
  assert.deepEqual(geometry(actual), geometry(expected));
  // Literal character runs and case portions use the same 720-DPI paint grid.
  for (let page = 0; page < actual.pageCount; page++) {
    const glyphs = actual.getPage(page).evaluateDisplayList().glyphs, control = expected.getPage(page).evaluateDisplayList().glyphs;
    glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - control[index]!.matrix[4]) <= 0.100001));
  }
});
