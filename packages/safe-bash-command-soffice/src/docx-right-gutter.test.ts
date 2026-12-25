import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-right-gutter/reference.json" with {type: "json"};

const encoder = new TextEncoder();
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "soffice" | "libreoffice", failure = false) {
  const original = input.slice(), previous = encoder.encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, failure ? 1 : 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    if (failure) {
      assert.ok(("stderr" in result ? result.stderr : stderr).includes("no usable"));
      assert.deepEqual(files.get("/input.pdf"), previous);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      return [];
    }
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.11, `${actual} != ${expected}`);

// Recorded line text and first-glyph positions from @matbee/libreoffice-converter 2.7.2 WASM PDFs.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference))
it(`matches recorded right binding gutter: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${name.includes("-rtl0-") ? "docx-left-gutter" : "docx-right-gutter"}/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [page, lines] of pages.entries()) {
    const glyphs = actual[page]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), lines.map(line => line.text).join(""));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    let offset = 0;
    for (const line of lines) {
      const run = glyphs.slice(offset, offset + line.text.length);
      near(run[0]!.matrix[4], line.x);
      for (const glyph of run) near(glyph.baselineY, line.y);
      offset += line.text.length;
    }
  }
  if (name.includes("-400-")) {
    const leftInput = new Uint8Array(await readFile(new URL(`./fixtures/docx-left-gutter/${name.replace("-rtl1-", "-rtl0-")}.docx`, import.meta.url)));
    const left = await convert(leftInput, route);
    assert.equal(actual.length, left.length);
    for (const [page, display] of actual.entries()) {
      assert.equal(display.glyphs.length, left[page]!.glyphs.length);
      for (const [index, glyph] of display.glyphs.entries()) {
        const control = left[page]!.glyphs[index]!;
        assert.equal(glyph.unicode, control.unicode);
        assert.ok(Math.abs(glyph.advanceWidth - control.advanceWidth) < 1e-9);
        near(glyph.baselineY, control.baselineY);
        near(glyph.matrix[4], control.matrix[4] - 20);
      }
    }
  }
});
const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (body: string, direction = '<w:rtlGutter/>', height = 15840) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:gutter="400"/><w:cols w:num="2" w:space="720" w:sep="1"/>${direction}</w:sectPr></w:body></w:document>`)});
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps right gutter rendering bounded and atomic on ${failure}`, async t => {
  const input = fixture(paragraph("Body")), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encoder.encode("existing PDF"), scratch = new Set<unknown>();
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.1 18 re")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("separator storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "separator painting reached");
    assert.equal(scratch.size, 0); assert.ok(largestRead <= 16384); assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});

for (const route of ["sync", "bytes", "file", "soffice"] as const) for (const count of [1, 2, 3]) for (const delta of [-0.05, 0])
// Multiple columns admit one physical twip; the single-column body keeps its 11pt bound.
it(`checks the usable-width boundary with a right gutter in ${count} columns at ${delta}pt (${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("I")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:gutter="${Math.round((432 - (count - 1) * 36 - count * ((count === 1 ? 11 : 0.05) + delta)) * 20)}"/><w:cols w:num="${count}" w:space="720"/><w:rtlGutter/></w:sectPr></w:body></w:document>`)});
  await convert(input, route, delta < 0);
});

for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves right gutter wrapping through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-right-gutter/column-limits-next-gutter-400-rtl1-c3-wrap.docx", import.meta.url)));
  assert.deepEqual(await convert(input, route), await convert(input, "bytes"));
});

for (const route of ["sync", "bytes"] as const) {
  for (const flag of ["", ' w:val="1"', ' w:val="true"', ' w:val="on"', ' w:val="0"', ' w:val="false"', ' w:val="off"'])
  it(`selects the binding side with rtlGutter ${flag || "omitted value"} without reversing columns (${route})`, async () => {
    const pages = await convert(fixture(paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second"), `<w:rtlGutter${flag}/>`), route);
    const right = ![' w:val="0"', ' w:val="false"', ' w:val="off"'].includes(flag);
    assert.equal(pages.length, 1);
    const glyphs = pages[0]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "FirstSecond");
    near(glyphs[0]!.matrix[4], right ? 90 : 110);
    near(glyphs[5]!.matrix[4], right ? 314 : 334);
  });
  it(`keeps section bidi independent of the right gutter (${route})`, async () => {
    const pages = await convert(fixture(paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second"), "<w:rtlGutter/><w:bidi/>"), route);
    const glyphs = pages[0]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "FirstSecond");
    near(glyphs[0]!.matrix[4], 314); near(glyphs[5]!.matrix[4], 90);
  });
}

for (const route of ["sync", "bytes"] as const)
it(`preserves all glyphs and pagination when moving the gutter to the right (${route})`, async () => {
  const body = Array.from({length: 12}, (_, index) => paragraph(`Row ${index}. alpha beta gamma delta epsilon zeta eta theta iota.`)).join("");
  const right = await convert(fixture(body, "<w:rtlGutter/>", 3960), route);
  const left = await convert(fixture(body, '<w:rtlGutter w:val="0"/>', 3960), route);
  assert.ok(right.length > 1);
  assert.equal(right.length, left.length);
  for (const [page, display] of right.entries()) {
    assert.equal(display.glyphs.length, left[page]!.glyphs.length);
    for (const [index, glyph] of display.glyphs.entries()) {
      const control = left[page]!.glyphs[index]!;
      assert.equal(glyph.unicode, control.unicode);
      near(glyph.matrix[4], control.matrix[4] - 20);
      near(glyph.baselineY, control.baselineY);
    }
  }
  const text = right.flatMap(page => page.glyphs.map(g => g.unicode)).join("");
  let offset = -1;
  for (let index = 0; index < 12; index++) {
    const next = text.indexOf(`Row ${index}.`, offset + 1);
    assert.ok(next > offset); offset = next;
  }
});
