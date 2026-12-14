import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { docxStoryLayout, type DocxStories } from "./docx-stories.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-mirror-margins/reference.json" with {type: "json"};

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

// Recorded line text and first-glyph positions from @matbee/libreoffice-converter 2.7.2 WASM PDFs.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference))
it(`matches recorded mirrored body margins: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-mirror-margins/${name}.docx`, import.meta.url)));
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

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (setting: string, left = 54, right = 90) => createStoredZipArchive({
  "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[1, 2, 3].map(() => paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second")).join('<w:p><w:r><w:br w:type="page"/></w:r></w:p>')}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="${left * 20}" w:right="${right * 20}"/><w:cols w:num="2" w:space="720" w:sep="1"/></w:sectPr></w:body></w:document>`),
  "word/settings.xml": encoder.encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${setting}</w:settings>`)
});

for (const route of ["sync", "bytes"] as const) {
  for (const flag of [undefined, "", ' w:val="1"', ' w:val="true"', ' w:val="on"', ' w:val="0"', ' w:val="false"', ' w:val="off"'])
  it(`honors mirrorMargins ${flag ?? "absent"} with explicit column/page breaks (${route})`, async () => {
    const pages = await convert(fixture(flag === undefined ? "" : `<w:mirrorMargins${flag}/>`), route);
    const mirror = flag !== undefined && ![' w:val="0"', ' w:val="false"', ' w:val="off"'].includes(flag);
    assert.equal(pages.length, 3);
    for (const [index, page] of pages.entries()) {
      assert.equal(page.glyphs.map(g => g.unicode).join(""), "FirstSecond");
      const left = mirror && index === 1 ? 90 : 54;
      near(page.glyphs[0]!.matrix[4], left);
      near(page.glyphs[5]!.matrix[4], left + 252);
      for (const glyph of page.glyphs) near(glyph.baselineY, 705.6);
    }
  });
  it(`keeps symmetric margins unchanged (${route})`, async () => {
    assert.deepEqual(await convert(fixture("<w:mirrorMargins/>", 72, 72), route), await convert(fixture("", 72, 72), route));
  });
  it(`keeps even/odd header selection independent of mirrored margins (${route})`, async () => {
    assert.deepEqual(await convert(fixture("<w:evenAndOddHeaders/>"), route), await convert(fixture(""), route));
  });
}

for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves mirrored body margins through the ${route} API`, async () => {
  for (const enabled of [0, 1]) {
    const name = `binding-page-next-mirror-c3-l90-r54-v${enabled}-pages`;
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-mirror-margins/${name}.docx`, import.meta.url)));
    const pages = await convert(input, route);
    assert.equal(pages.length, 3);
    for (const [index, page] of pages.entries()) {
      assert.equal(page.glyphs.map(g => g.unicode).join(""), `Row 00${index + 1}.`);
      near(page.glyphs[0]!.matrix[4], enabled && index === 1 ? 54.1 : 90.1);
      assert.ok(page.glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
      for (const glyph of page.glyphs) near(glyph.baselineY, 705.6);
    }
  }
});

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps mirrored margin rendering bounded and atomic on ${failure}`, async t => {
  const input = fixture("<w:mirrorMargins/>"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encoder.encode("existing PDF"), scratch = new Set<unknown>();
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.1 ")) {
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

it("selects mirrored margins by physical page without changing authored margins", () => {
  const margins = Object.freeze({top: 72, bottom: 72, left: 54, right: 90, header: 36, footer: 36});
  const stories: DocxStories = {header: [], footer: [], margins, mirrorMargins: true};
  assert.equal(docxStoryLayout(612, 792, stories, 2, 3, 1).left, 90);
  assert.equal(docxStoryLayout(612, 792, stories, 1, 3, 2).left, 54);
  assert.equal(docxStoryLayout(612, 792, stories, 3).left, 54);
  assert.deepEqual(stories.margins, margins);
});

// Short pages exercise natural page/column transitions without hundreds of paragraphs.
for (const route of ["sync", "bytes"] as const) for (const count of [1, 2, 3])
it(`mirrors naturally flowing body text across ${count} columns (${route})`, async () => {
  const labels = Array.from({length: count * 4 + 1}, (_, i) => `Row ${i + 1}.`);
  const input = createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${labels.map(paragraph).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="1460"/><w:pgMar w:top="360" w:bottom="360" w:left="1080" w:right="1800"/><w:cols w:num="${count}" w:space="720"/></w:sectPr></w:body></w:document>`),
    "word/settings.xml": encoder.encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:mirrorMargins/></w:settings>')
  });
  const pages = await convert(input, route);
  assert.equal(pages.length, 3);
  for (const [index, page] of pages.entries()) {
    const lines = labels.slice(index * count * 2, (index + 1) * count * 2);
    assert.equal(page.glyphs.map(g => g.unicode).join(""), lines.join(""));
    let offset = 0;
    for (const [line, text] of lines.entries()) {
      const run = page.glyphs.slice(offset, offset + text.length);
      near(run[0]!.matrix[4], (index === 1 ? 90 : 54) + Math.floor(line / 2) * (504 / count));
      for (const glyph of run) near(glyph.baselineY, 41.3 - line % 2 * 18);
      offset += text.length;
    }
  }
});
