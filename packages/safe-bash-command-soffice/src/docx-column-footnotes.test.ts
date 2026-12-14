import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import expected from "./fixtures/docx-column-footnotes/expected.json" with {type: "json"};

const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, route: typeof routes[number], valid = true) {
  const original = input.slice(), previous = new TextEncoder().encode("Existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
    await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, valid ? 0 : 1, "stderr" in result ? result.stderr : stderr);
  const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (!valid) { assert.deepEqual(output, previous); return; }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}


// Glyph origins recorded from Matbee LibreOffice converter 2.7.2 WASM.
for (const [name, reference] of Object.entries(expected)) it(`preserves column footnote geometry: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-column-footnotes/${name}.docx`, import.meta.url)));
  const display = (await convert(input, "bytes"))!;
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  const recorded = reference.filter(g => g.char.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), recorded.map(g => g.char).join(""));
  for (const [i, glyph] of glyphs.entries()) {
    const target = recorded[i]!;
    assert.equal(glyph.fontName, target.font);
    assert.equal(glyph.fontSize, target.size);
    assert.ok(Math.abs(glyph.matrix[4] - target.xy[0]!) < 0.2, `x ${i}`);
    assert.ok(Math.abs(792 - glyph.baselineY - target.xy[1]!) < 0.2, `y ${i}`);
  }
});
for (const route of routes.filter(route => route !== "bytes")) it(`preserves column footnotes through ${route}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-column-footnotes/column-note-compose-next-footnote-c3-wrap.docx", import.meta.url)));
  const actual = (await convert(input, route))!, reference = (await convert(input, "bytes"))!;
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.unicode).join(""));
  for (const [i, glyph] of actual.glyphs.entries()) {
    const target = reference.glyphs[i]!;
    assert.equal(glyph.fontName, target.fontName); assert.equal(glyph.fontSize, target.fontSize);
    assert.ok(Math.abs(glyph.matrix[4] - target.matrix[4]) < 0.001);
    assert.ok(Math.abs(glyph.baselineY - target.baselineY) < 0.001);
  }
  assert.equal(actual.images.length, 0);
  assert.equal(actual.paths.length, reference.paths.length);
});

function fixture(count = 3, repetitions = 1) {
  const body = [1, 2].map(id => `<w:p><w:r>${id === 2 ? '<w:br w:type="column"/>' : ''}<w:t>Body${id}</w:t><w:footnoteReference w:id="${id}"/></w:r></w:p>`).join("");
  const notes = [1, 2].map(id => `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/><w:t>${`Note${id} `.repeat(repetitions)}</w:t></w:r></w:p></w:footnote>`).join("");
  return createStoredZipArchive({
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>'),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:num="${count}" w:space="720"/></w:sectPr></w:body></w:document>`),
    "word/footnotes.xml": new TextEncoder().encode(`<w:footnotes xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${notes}</w:footnotes>`)
  });
}
for (const route of ["bytes", "sync"] as const) for (const count of [2, 3]) it(`anchors two footnotes in their own columns (${count}, ${route})`, async () => {
  const display = (await convert(fixture(count), route))!;
  const glyphs = display.glyphs, text = glyphs.map(g => g.unicode).join("");
  const width = (432 - (count - 1) * 36) / count;
  for (const id of [1, 2]) {
    const body = glyphs[text.indexOf(`Body${id}`)]!, note = glyphs[text.indexOf(`${id}Note${id}`)]!;
    assert.equal(body.matrix[4], 90.1 + (id - 1) * (width + 36));
    assert.equal(note.matrix[4], body.matrix[4] - 0.1);
    assert.ok(body.baselineY > 680);
    assert.ok(note.baselineY < 90 && note.baselineY > 72);
  }
});
for (const route of ["bytes", "sync"] as const) it(`rejects oversized column footnotes atomically (${route})`, async () => {
  await convert(fixture(3, 500), route, false);
});
for (const route of ["soffice", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps column footnotes bounded and atomic on ${failure} (${route})`, async t => {
  const input = fixture(2);
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(" Tm")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("footnote storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...context, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "footnote painting reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
