import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-explicit-columns/reference.json" with {type: "json"};
import childCountReference from "./fixtures/docx-column-child-count/reference.json" with {type: "json"};
import rtlReference from "./fixtures/docx-rtl-explicit-columns/reference.json" with {type: "json"};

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

// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyph positions.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference).filter(([name]) => route === "bytes" || name.endsWith("-breaks")))
it(`matches recorded explicit column geometry: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-explicit-columns/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [index, expected] of pages.entries()) {
    const glyphs = actual[index]!.glyphs.filter(g => g.unicode.trim());
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, expected.lines.map(line => [...line.text].filter(char => char.trim()).join("")).join(""));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    let offset = 0;
    for (const line of expected.lines) {
      for (const [index, x] of line.glyphX.entries()) {
        if (!line.text[index]?.trim()) continue;
        const glyph = glyphs[offset++]!;
        near(glyph.matrix[4], x); near(glyph.baselineY, 792 - line.origin[1]!);
      }
    }
  }
});
for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves explicit columns through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-explicit-columns/column-properties-next-widefirst-c3-g720-breaks.docx", import.meta.url)));
  assert.deepEqual(await convert(input, route), await convert(input, "bytes"));
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM nonspace glyph origins.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(rtlReference))
it(`matches recorded RTL explicit column flow: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-rtl-explicit-columns/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [index, expected] of pages.entries()) {
    const glyphs = actual[index]!.glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), [...expected.text].filter(char => char.trim()).join(""));
    assert.equal(glyphs.length, expected.xy.length);
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    for (const [index, [x, y]] of expected.xy.entries()) {
      near(glyphs[index]!.matrix[4], x!); near(glyphs[index]!.baselineY, y!);
    }
  }
});
for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves RTL explicit columns through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-rtl-explicit-columns/rtl-explicit-compose-c3-breaks-widefirst-rtl1.docx", import.meta.url)));
  assert.deepEqual(await convert(input, route), await convert(input, "bytes"));
});

// Recorded Matbee LibreOffice WASM 2.7.2 output: count variants are identical
// to matching-num controls. Keep the full natural-flow matrix on the retained path.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(childCountReference).filter(([name]) => route === "bytes" || name.includes("-breaks-")))
for (const variant of name.endsWith("-matching") ? ["matching", "omitted-num", "num1", "num-other"] : [name])
it(`derives explicit column count from children: ${name} / ${variant} (${route})`, async () => {
  const inputName = name.endsWith("-matching") ? name.slice(0, -"matching".length) + variant : name;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-column-child-count/${inputName}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [index, expected] of pages.entries()) {
    const glyphs = actual[index]!.glyphs.filter(g => g.unicode.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), [...expected.text].filter(char => char.trim()).join(""));
    assert.equal(glyphs.length, expected.xy.length);
    for (const [index, [x, y]] of expected.xy.entries()) {
      near(glyphs[index]!.matrix[4], x!); near(glyphs[index]!.baselineY, y!);
    }
  }
});
for (const [route, variant] of [["file", "omitted-num"], ["soffice", "num1"], ["libreoffice", "num-other"]] as const)
it(`derives explicit column count through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-column-child-count/c3-breaks-${variant}.docx`, import.meta.url)));
  const matching = new Uint8Array(await readFile(new URL("./fixtures/docx-column-child-count/c3-breaks-matching.docx", import.meta.url)));
  assert.deepEqual(await convert(input, route), await convert(matching, "bytes"));
});

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (body: string, height = 15840, rtl = false) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:equalWidth="0" w:space="720" w:sep="1"><w:col w:w="5280" w:space="720"/><w:col w:w="2640"/></w:cols><w:bidi w:val="${Number(rtl)}"/></w:sectPr></w:body></w:document>`)});
for (const route of ["sync", "bytes"] as const) {
  it(`rewraps a paragraph across unequal columns and restarts the next page (${route})`, async () => {
    // Keep the recorded unkerned wrapping independent of implicit run defaults.
    const input = fixture(Array.from({length: 6}, (_, i) => paragraph(`Row 00${i + 1} alpha beta gamma delta epsilon.`).replace("<w:rPr>", '<w:rPr><w:kern w:val="0"/>')).join(""), 3960);
    const pages = await convert(input, route);
    assert.equal(pages.length, 2);
    const expected = [
      [[90, 111.6, "Row 001 alpha beta gamma delta epsilon."], [90, 93.6, "Row 002 alpha beta gamma delta epsilon."], [90, 75.6, "Row 003 alpha beta gamma delta epsilon."], [390, 111.6, "Row 004 alpha beta "], [390, 93.6, "gamma delta epsilon."], [390, 75.6, "Row 005 alpha beta "]],
      [[90, 111.6, "gamma delta epsilon."], [90, 93.6, "Row 006 alpha beta gamma delta epsilon."]]
    ] as const;
    for (const [index, lines] of expected.entries()) {
      const glyphs = pages[index]!.glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), lines.map(line => line[2]).join(""));
      let offset = 0;
      for (const [x, y, text] of lines) {
        near(glyphs[offset]!.matrix[4], x); near(glyphs[offset]!.baselineY, y);
        offset += text.length;
      }
    }
  });
  it(`resets unequal columns after explicit page and column breaks (${route})`, async () => {
    const pages = await convert(fixture(paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second") + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph("Next")), route);
    assert.equal(pages.length, 2);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "FirstSecond");
    near(pages[0]!.glyphs[5]!.matrix[4], 390);
    near(pages[1]!.glyphs[0]!.matrix[4], 90);
  });
}

for (const route of ["sync", "bytes"] as const)
it(`keeps unequal gaps physical and restarts RTL columns after a page break (${route})`, async () => {
  const body = paragraph("First") + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second")
    + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Third")
    + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph("Next");
  const input = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:equalWidth="0" w:sep="1"><w:col w:w="3600" w:space="360"/><w:col w:w="1800" w:space="1080"/><w:col w:w="1800"/></w:cols><w:bidi/></w:sectPr></w:body></w:document>`)});
  const pages = await convert(input, route);
  assert.equal(pages.length, 2);
  assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "FirstSecondThird");
  for (const [offset, x] of [[0, 432], [5, 288], [11, 90]] as const) near(pages[0]!.glyphs[offset]!.matrix[4], x);
  assert.equal(pages[1]!.glyphs.map(g => g.unicode).join(""), "Next");
  near(pages[1]!.glyphs[0]!.matrix[4], 432);
  for (const page of pages) {
    const separators = page.paths.filter(path => path.fillColor);
    assert.equal(separators.length, 2);
    for (const [index, x] of [279, 405].entries()) {
      const rect = separators[index]!.segments[0];
      assert.ok(rect?.kind === "rect"); near(rect.x, x);
    }
  }
});

for (const rtl of [false, true]) for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps explicit column rendering bounded and atomic on ${failure} (RTL ${rtl})`, async t => {
  const input = fixture(paragraph("Body"), 15840, rtl), backing = createMemoryFuseFileSystem(), controller = new AbortController();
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

for (const route of ["sync", "bytes"] as const)
for (const columns of [
  '<w:col w:w="0"/><w:col w:w="8640"/>',
  '<w:col w:w="-1"/><w:col w:w="8641"/>',
  '<w:col/><w:col w:w="2640"/>',
  '<w:col w:w="5280" w:space="-1"/><w:col w:w="2640"/>',
  '<w:col w:w="5280" w:space="720"/>',
  '<w:col w:w="5280" w:space="720"/><w:col w:w="4000"/>',
  '<w:col w:w="2000"/><w:col w:w="2000"/><w:col w:w="2000"/><w:col w:w="2642"/>'
]) it(`rejects malformed explicit columns atomically: ${columns} (${route})`, async () => {
  const input = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Body")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800"/><w:cols w:equalWidth="0">${columns}</w:cols></w:sectPr></w:body></w:document>`)});
  const previous = encoder.encode("existing PDF"), original = input.slice();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("column"));
  assert.deepEqual(files.get("/input.docx"), original); assert.deepEqual(files.get("/input.pdf"), previous);
});

// Exact column origins recorded from Matbee LibreOffice WASM 2.7.2.
// Include the three zero-gap controls that already agreed before quantization.
const physicalGeometry = [
  {widths: [1320, 2640, 3960], gap: 360, x: [90.1, 174.05, 324]},
  {widths: [756, 1512, 2268, 3024], gap: 360, x: [90.1, 145.85, 239.4, 370.75]},
  {widths: [480, 960, 1440, 1920, 2400], gap: 360, x: [90.1, 132.05, 198, 287.95, 401.9]},
  {widths: [1140, 1140, 1140, 1140, 1140, 1140], gap: 360, x: [90.1, 165.05, 240, 314.95, 389.9, 464.85]},
  {widths: [925, 925, 925, 925, 925, 925, 930], gap: 360, x: [90.1, 154.3, 218.5, 282.7, 346.9, 411.1, 475.3]},
  {widths: [765, 765, 765, 765, 765, 765, 765, 765], gap: 360, x: [90.1, 146.3, 202.5, 258.7, 314.9, 371.1, 427.3, 483.5]},
  {widths: [540, 540, 540, 540, 540, 540, 540, 540, 540, 540], gap: 360, x: [90.1, 135.05, 180, 224.95, 269.9, 314.85, 359.8, 404.75, 449.7, 494.65]},
  {widths: [2880, 5760], gap: 0, x: [90.1, 234.1]},
  {widths: [5760, 2880], gap: 0, x: [90.1, 378.1]},
  {widths: [4320, 4320], gap: 0, x: [90.1, 306.05]},
  {widths: [2880, 2880, 2880], gap: 0, x: [90.1, 234.1, 378.1]},
  {widths: [1440, 1440, 1440, 1440, 1440, 1440], gap: 0, x: [90.1, 162.05, 234, 305.95, 377.9, 449.85]}
];
for (const route of ["sync", "bytes", "file", "soffice", "libreoffice"] as const)
for (const {widths, gap, x} of physicalGeometry.filter(row => route === "sync" || route === "bytes" || row.widths.length === 10))
it(`quantizes physical column frames ${widths.join(":")}, gap ${gap} (${route})`, async () => {
  const body = widths.map((_, index) => paragraph(`C${index + 1}`).replace("<w:t>", `${index ? '<w:br w:type="column"/>' : ""}<w:t>`)).join("");
  const input = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:equalWidth="0" w:num="${widths.length}" w:space="${gap}">${widths.map((width, index) => `<w:col w:w="${width}" w:space="${index + 1 < widths.length ? gap : 0}"/>`).join("")}</w:cols></w:sectPr></w:body></w:document>`)});
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!.glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), widths.map((_, index) => `C${index + 1}`).join(""));
  assert.deepEqual(glyphs.filter(g => g.unicode === "C").map(g => Math.round(g.matrix[4] * 1e8) / 1e8), x);
  assert.ok(glyphs.every(g => g.baselineY === 705.6 && g.fontSize === 12 && g.fontName === "LiberationSans"));
});

for (const route of ["sync", "bytes"] as const)
it(`wraps at the physical frame width and reflows into the final column (${route})`, async () => {
  // Four 12pt Arial Ms fit the authored 40pt width, but not its 39.95pt frame.
  const input = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("M".repeat(16))}<w:sectPr><w:pgSz w:w="12240" w:h="3960"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:equalWidth="0" w:space="0"><w:col w:w="800"/><w:col w:w="7840"/></w:cols></w:sectPr></w:body></w:document>`)});
  const pages = await convert(input, route);
  assert.equal(pages.length, 1);
  const glyphs = pages[0]!.glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "M".repeat(16));
  assert.deepEqual(glyphs.map(g => g.baselineY), [111.6, 111.6, 111.6, 93.6, 93.6, 93.6, 75.6, 75.6, 75.6, ...Array<number>(7).fill(111.6)]);
  assert.ok(Math.abs(glyphs[9]!.matrix[4] - 130.05) < 1e-8);
});
