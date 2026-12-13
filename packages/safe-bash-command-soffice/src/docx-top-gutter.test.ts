import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-top-gutter/reference.json" with {type: "json"};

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
it(`matches recorded top binding gutter: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-top-gutter/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [page, lines] of pages.entries()) {
    const glyphs = actual[page]!.glyphs;
    assert.equal(glyphs.map(g => g.unicode).join("").trimEnd(), lines.map(line => line.text.trimEnd()).join(""));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    let offset = 0;
    for (const line of lines) {
      const run = glyphs.slice(offset, offset + line.text.trimEnd().length);
      near(run[0]!.matrix[4], line.x);
      for (const glyph of run) near(glyph.baselineY, line.y);
      offset += line.text.trimEnd().length;
    }
  }
});
const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (body: string, flag = "", rtl = false, gutter = 400) => createStoredZipArchive({
  "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800" w:gutter="${gutter}"/><w:cols w:num="2" w:space="720" w:sep="1"/>${rtl ? "<w:rtlGutter/>" : ""}</w:sectPr></w:body></w:document>`),
  "word/settings.xml": encoder.encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:gutterAtTop${flag}/></w:settings>`)
});
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps top gutter rendering bounded and atomic on ${failure}`, async t => {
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


for (const route of ["sync", "bytes"] as const) {
  for (const flag of ["", ' w:val="1"', ' w:val="true"', ' w:val="on"', ' w:val="0"', ' w:val="false"', ' w:val="off"'])
  it(`honors top gutter ${flag || "omitted value"} and explicit column/page breaks (${route})`, async () => {
    const body = paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second")
      + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph("Third");
    const pages = await convert(fixture(body, flag), route);
    const top = ![' w:val="0"', ' w:val="false"', ' w:val="off"'].includes(flag);
    assert.equal(pages.length, 2);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "FirstSecond");
    assert.equal(pages[1]!.glyphs.map(g => g.unicode).join(""), "Third");
    near(pages[0]!.glyphs[0]!.matrix[4], top ? 90 : 110);
    near(pages[0]!.glyphs[5]!.matrix[4], top ? 324 : 334);
    near(pages[1]!.glyphs[0]!.matrix[4], top ? 90 : 110);
    for (const glyph of [pages[0]!.glyphs[0]!, pages[0]!.glyphs[5]!, pages[1]!.glyphs[0]!]) near(glyph.baselineY, 792 - (top ? 106.4 : 86.4));
  });
  it(`top gutter takes precedence over rtlGutter (${route})`, async () => {
    const body = paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second");
    assert.deepEqual(await convert(fixture(body, "", true), route), await convert(fixture(body), route));
  });
}

for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves top gutter rendering through the ${route} API`, async () => {
  const name = "binding-page-next-top-c3-g400-v1-short";
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-top-gutter/${name}.docx`, import.meta.url)));
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "Row 001.");
  near(pages[0]!.glyphs[0]!.matrix[4], 90.1);
  near(pages[0]!.glyphs[0]!.baselineY, 792 - 106.4);
});

for (const route of ["sync", "bytes", "file", "soffice"] as const)
it(`rejects a top gutter leaving no usable height atomically (${route})`, async () => {
  await convert(fixture(paragraph("Body"), "", false, 14400), route, true);
});
