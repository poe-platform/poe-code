import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-rtl-columns/reference.json" with {type: "json"};

const encoder = new TextEncoder();
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "soffice" | "libreoffice") {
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
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.11, `${actual} != ${expected}`);

// Recorded glyph positions from @matbee/libreoffice-converter 2.7.2 WASM PDFs.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference).filter(([name]) => route === "bytes" || name.endsWith("-breaks")))
it(`matches recorded section column direction: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtl-columns/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [page, lines] of pages.entries()) {
    const glyphs = actual[page]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").trimEnd(), lines.map(line => line.text.trimEnd()).join(""));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    let offset = 0;
    for (const line of lines) {
      for (const [index, x] of line.x.slice(0, line.text.trimEnd().length).entries()) {
        const glyph = glyphs[offset + index]!;
        near(glyph.matrix[4], x); near(glyph.baselineY, line.y);
      }
      offset += line.text.trimEnd().length;
    }
  }
});
for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves RTL section columns through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-rtl-columns/column-properties-next-bidi1-c3-g720-breaks.docx", import.meta.url)));
  assert.deepEqual(await convert(input, route), await convert(input, "bytes"));
});

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (body: string, direction = "<w:bidi/>", height = 15840, count = 2) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:num="${count}" w:space="720" w:sep="1"/>${direction}</w:sectPr></w:body></w:document>`)});
for (const route of ["sync", "bytes"] as const) {
  for (const flag of ["", ' w:val="1"', ' w:val="true"', ' w:val="on"', ' w:val="0"', ' w:val="false"', ' w:val="off"'])
  it(`honors section bidi ${flag || "omitted value"} without changing paragraph alignment (${route})`, async () => {
    const pages = await convert(fixture(paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second") + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph("Next"), `<w:bidi${flag}/>`), route);
    const rtl = ![' w:val="0"', ' w:val="false"', ' w:val="off"'].includes(flag);
    assert.equal(pages.length, 2);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "FirstSecond");
    near(pages[0]!.glyphs[0]!.matrix[4], rtl ? 324 : 90);
    near(pages[0]!.glyphs[5]!.matrix[4], rtl ? 90 : 324);
    assert.equal(pages[1]!.glyphs.map(g => g.unicode).join(""), "Next");
    near(pages[1]!.glyphs[0]!.matrix[4], rtl ? 324 : 90);
  });
  it(`preserves wrapping, pagination and separator positions while reversing column progression (${route})`, async () => {
    const body = paragraph("alpha beta gamma delta epsilon ".repeat(18));
    const ltr = await convert(fixture(body, "", 3960), route);
    const rtl = await convert(fixture(body, "<w:bidi/>", 3960), route);
    assert.ok(ltr.length > 1); assert.equal(rtl.length, ltr.length);
    for (const [index, page] of ltr.entries()) {
      const reversed = rtl[index]!;
      assert.deepEqual(reversed.paths, page.paths);
      assert.equal(reversed.glyphs.length, page.glyphs.length);
      for (const [j, glyph] of page.glyphs.entries()) {
        const actual = reversed.glyphs[j]!;
        assert.equal(actual.unicode, glyph.unicode);
        assert.equal(actual.fontName, glyph.fontName); assert.equal(actual.fontSize, glyph.fontSize);
        near(actual.baselineY, glyph.baselineY);
        near(actual.matrix[4], glyph.matrix[4] + (glyph.matrix[4] < 306 ? 234 : -234));
      }
    }
  });
}

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps five-column RTL rendering bounded and atomic on ${failure}`, async t => {
  const input = fixture(paragraph("Body"), "<w:bidi/>", 15840, 5), backing = createMemoryFuseFileSystem(), controller = new AbortController();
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
