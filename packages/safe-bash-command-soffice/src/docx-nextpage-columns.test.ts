import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-nextpage-columns/reference.json" with {type: "json"};

const encoder = new TextEncoder();
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "soffice" | "libreoffice", success = true) {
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
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) { assert.deepEqual(output, previous); return []; }
    const pdf = PdfDocument.load(output);
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.11, `${actual} != ${expected}`);

// Recorded line text and first-glyph positions from @matbee/libreoffice-converter 2.7.2 WASM PDFs.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference))
it(`matches recorded next-page column sections: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-nextpage-columns/${name}.docx`, import.meta.url)));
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


const paragraph = (text: string, properties = "", before = "") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr>${before}<w:t>${text}</w:t></w:r></w:p>`;
function document(sections: {count?: number | undefined; gap?: number; lines: string[]; type?: string; breaks?: boolean; separator?: boolean}[], height = 792) {
  return createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${sections.map((section, index) => {
    const properties = `<w:sectPr><w:type w:val="${section.type ?? "nextPage"}"/><w:pgSz w:w="12240" w:h="${height * 20}"/><w:pgMar w:top="360" w:bottom="360" w:left="1800" w:right="1800"/>${section.count === undefined ? "" : `<w:cols w:num="${section.count}" w:space="${(section.gap ?? 36) * 20}" w:sep="${section.separator ? 1 : 0}"/>`}</w:sectPr>`;
    return section.lines.map((text, line) => paragraph(text, index + 1 < sections.length && line + 1 === section.lines.length ? properties : "", section.breaks && line ? '<w:br w:type="column"/>' : "")).join("") + (index + 1 === sections.length ? properties : "");
  }).join("")}</w:body></w:document>`)});
}

for (const route of ["sync", "bytes"] as const) {
  for (const count of [undefined, 1]) it(`resets columns and separators in a third section with ${count ?? "omitted"} columns (${route})`, async () => {
    const pages = await convert(document([
      {count: 2, gap: 18, lines: ["A1", "A2"], breaks: true, separator: true},
      {count: 3, gap: 45, lines: ["B1", "B2", "B3"], breaks: true},
      {count, lines: ["C1", "C2"]}
    ]), route);
    assert.equal(pages.length, 3);
    assert.deepEqual(pages.map(page => page.glyphs.map(g => g.unicode).join("")), ["A1A2", "B1B2B3", "C1C2"]);
    for (const [index, positions] of [[90, 315], [90, 249, 408], [90, 90]].entries()) {
      for (const [line, x] of positions.entries()) {
        near(pages[index]!.glyphs[line * 2]!.matrix[4], x);
        near(pages[index]!.glyphs[line * 2]!.baselineY, 759.6 - (index === 2 ? line * 18 : 0));
      }
    }
    assert.equal(pages[0]!.paths.length, 1);
    assert.equal(pages[1]!.paths.length, 0);
    assert.equal(pages[2]!.paths.length, 0);
  });

  it(`retains each section through natural column and page overflow (${route})`, async () => {
    const a = Array.from({length: 5}, (_, i) => `A${i}`), b = Array.from({length: 7}, (_, i) => `B${i}`);
    const pages = await convert(document([{count: 2, gap: 18, lines: a}, {count: 3, gap: 45, lines: b}, {lines: ["C0"]}], 73), route);
    assert.equal(pages.length, 5);
    assert.deepEqual(pages.map(page => page.glyphs.map(g => g.unicode).join("")), [a.slice(0, 4).join(""), a[4], b.slice(0, 6).join(""), b[6], "C0"]);
    for (const [index, page] of pages.entries()) for (let line = 0; line < page.glyphs.length / 2; line++) {
      const x = 90 + Math.floor(line / 2) * (index === 0 ? 225 : 159);
      near(page.glyphs[line * 2]!.matrix[4], x);
      // Writer snaps the 73 pt page edge to 26 mm (73.7 pt).
      near(page.glyphs[line * 2]!.baselineY, 41.3 - line % 2 * 18);
    }
  });

  it(`keeps explicit page and column breaks inside their section (${route})`, async () => {
    const pages = await convert(document([{count: 2, lines: ["A", 'B</w:t><w:br w:type="page"/><w:t>C', "D"], breaks: true}, {count: 3, lines: ["E", "F", "G"], breaks: true}]), route);
    assert.deepEqual(pages.map(page => page.glyphs.map(g => g.unicode).join("")), ["AB", "CD", "EFG"]);
    assert.deepEqual(pages.map(page => page.glyphs.map(g => g.matrix[4])), [[90.1, 324.1], [90.1, 324.1], [90.1, 246.1, 402.1]]);
  });

  for (const type of ["oddPage", "evenPage", "nextColumn"]) it(`rejects unsupported ${type} transitions atomically (${route})`, async () => {
    await convert(document([{count: 2, lines: ["A"]}, {count: 3, lines: ["B"], type}]), route, false);
  });
}

for (const route of ["file", "soffice", "libreoffice"] as const) it(`converts next-page section columns through ${route}`, async () => {
  const name = "column-sections-next-nextPage-2to3-g360-900";
  const pages = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-nextpage-columns/${name}.docx`, import.meta.url))), route);
  assert.equal(pages.length, 2);
  for (const [index, lines] of reference[name].entries()) {
    assert.equal(pages[index]!.glyphs.map(g => g.unicode).join(""), lines.map(line => line.text).join(""));
    let offset = 0;
    for (const line of lines) { near(pages[index]!.glyphs[offset]!.matrix[4], line.x); near(pages[index]!.glyphs[offset]!.baselineY, line.y); offset += line.text.length; }
  }
  await convert(document([{count: 2, lines: ["A"]}, {count: 3, lines: ["B"], type: "oddPage"}]), route, false);
});

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps next-page column sections bounded and atomic on ${failure}`, async t => {
  const input = document([{count: 2, lines: ["A1", "A2"], breaks: true, separator: true}, {count: 3, lines: ["B1", "B2", "B3"], breaks: true}]), backing = createMemoryFuseFileSystem(), controller = new AbortController();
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


for (const route of ["sync", "bytes"] as const) it(`keeps single-column defaults without explicit margins (${route})`, async () => {
  const input = (columns: string) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Body")}<w:sectPr>${columns}</w:sectPr></w:body></w:document>`)});
  assert.deepEqual(await convert(input('<w:cols w:num="1"/>'), route), await convert(input(""), route));
});
