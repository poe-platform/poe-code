import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-body-font-advances/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyph origins. Normalize
// each line independently while checking the separate 0.1pt text-device origin.
for (const route of ["sync", "command", "async", "file"] as const)
for (const sample of measurements)
if (route === "sync" || route === "command" || sample.name === "arial-t-c1")
it(`paints embedded body font advances: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-body-font-advances/${sample.name}.docx`, import.meta.url)));
  const {glyphs: painted} = await convert(input, route);
  const glyphs = painted.filter(g => g.unicode !== " ");
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.lines.map(line => line.text).join(""));
  let offset = 0;
  for (const line of sample.lines) {
    const actual = glyphs.slice(offset, offset + line.text.length);
    assert.ok(Math.abs(actual[0]!.matrix[4] - 90.1) < 0.00001, "Writer text-device origin");
    for (const [index, glyph] of actual.entries()) {
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName.replaceAll("-", ""), sample.font);
      assert.ok(Math.abs(792 - glyph.baselineY - line.y) < 0.001, "unchanged wrapping/baseline");
      const relative = glyph.matrix[4] - actual[0]!.matrix[4];
      assert.ok(Math.abs(relative - line.origins[index]!) < 0.001,
        `glyph ${index} relative origin ${relative}, expected ${line.origins[index]}`);
    }
    offset += actual.length;
  }
});

function baselineInput(property: string) {
  return createStoredZipArchive({
    "[Content_Types].xml": new TextEncoder().encode('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'),
    "_rels/.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'),
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>'),
    "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Reset"><w:rPr><w:vertAlign w:val="baseline"/></w:rPr></w:style></w:styles>'),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${["Before ", "X", " After"].map((text, index) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${index === 1 ? property : ""}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)
  });
}

// Recorded @matbee/libreoffice-converter 2.7.2 actual WASM body origins:
// only a directly authored baseline starts a new paint portion. Inherited Reset,
// omitted alignment and position zero stay continuous, including at 576 DPI.
for (const route of ["sync", "async", "file", "command"] as const)
it(`preserves explicit baseline reset paint boundaries (${route})`, async () => {
  for (const property of ["", '<w:position w:val="0"/>', '<w:vertAlign w:val="baseline"/>', '<w:rStyle w:val="Reset"/>']) {
    const input = baselineInput(property);
    const {glyphs} = await convert(input, route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before X After");
    const reset = property.includes("baseline");
    const origins = reset ? [38.7, 46.7, 50.024] : [38.652, 46.644, 49.968];
    for (const [index, expected] of origins.entries()) {
      const glyph = glyphs[7 + index]!;
      assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - expected) < 0.02, `${property}: relative glyph ${index} at ${glyph.matrix[4] - glyphs[0]!.matrix[4]}, expected ${expected}`);
      assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
      assert.equal(glyph.fontSize, 12);
      assert.equal(glyph.fontName, "LiberationSans");
    }
    assert.equal(glyphs[0]!.matrix[4], 90.1, "independent text-device origin");
  }
});

// Independently read with fontkit from the bundled hmtx tables (2048 UPEM),
// for t, f, a in each face. PDF advances truncate these to units of 1/1000;
// styled portion origins round the original layout advance to whole twips.
const faces = [
  {family: "Arial", style: "Regular", advances: [569, 569, 1139]},
  {family: "Arial", style: "Bold", advances: [682, 682, 1139]},
  {family: "Arial", style: "Italic", advances: [569, 569, 1139]},
  {family: "Arial", style: "BoldItalic", advances: [682, 682, 1139]},
  {family: "Times New Roman", style: "Regular", advances: [569, 682, 909]},
  {family: "Times New Roman", style: "Bold", advances: [682, 682, 1024]},
  {family: "Times New Roman", style: "Italic", advances: [569, 569, 1024]},
  {family: "Times New Roman", style: "BoldItalic", advances: [569, 682, 1024]},
];
for (const route of ["sync", "command"] as const)
it(`preserves mixed-face paint positions and decoration at 9 and 18pt (${route})`, async () => {
  const paragraphs = [9, 18].map(size => `<w:p>${faces.map(face => `<w:r><w:rPr><w:rFonts w:ascii="${face.family}"/><w:sz w:val="${size * 2}"/>${face.style.includes("Bold") ? "<w:b/>" : ""}${face.style.includes("Italic") ? "<w:i/>" : ""}<w:u w:val="single"/></w:rPr><w:t>tfa</w:t></w:r>`).join("")}</w:p>`).join("");
  const input = createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
  const {glyphs, paths} = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "tfa".repeat(faces.length * 2));
  for (const [line, size] of [9, 18].entries()) {
    let x = 90, layoutX = 90;
    for (const [index, face] of faces.entries()) {
      layoutX = Math.round(layoutX * 20) / 20;
      x = layoutX + 0.1;
      for (const [character, advance] of face.advances.entries()) {
        const width = Math.trunc(advance * 1000 / 2048);
        const glyph = glyphs[line * faces.length * 3 + index * 3 + character]!;
        assert.equal(glyph.fontSize, size);
        assert.ok(glyph.fontName.includes(face.family === "Arial" ? "LiberationSans" : "LiberationSerif"));
        // At 9pt the two 682-unit advances quantize to a +1 PDF
        // adjustment before the third glyph; decoration keeps its layout cursor.
        const paintOffset = size === 9 && character === 2 && face.advances[0] === 682 ? -0.009 : 0;
        assert.ok(Math.abs(glyph.matrix[4] - x - paintOffset) < 0.00001, "glyph follows quantized paint advances at the portion layout origin");
        assert.ok(Math.abs(glyph.advanceWidth - width * size / 1000) < 0.00001);
        const center = x + glyph.advanceWidth / 2;
        assert.ok(paths.some(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && Math.abs(start.y - glyph.baselineY) < 3 && start.x < center && end.x > center;
        }), "underline covers each painted glyph");
        x += width * size / 1000;
        layoutX += advance * size / 2048;
      }
    }
    const baseline = glyphs[line * faces.length * 3]!.baselineY;
    const ends = paths.flatMap(path => path.segments.filter(segment => segment.kind === "line" && Math.abs(segment.y - baseline) < 3).map(segment => segment.kind === "line" ? segment.x : 0));
    assert.ok(Math.abs(Math.max(...ends) - (x - 0.1)) < 0.00001, "underline retains its independent layout origin and painted advance");
  }
});

for (const fixture of ["direct-baseline", "docx-body-font-advances/arial-t-c1", "docx-body-tracking-layout/body", "docx-carlito-widths/bold", "docx-dejavu-widths/sans-body-font-dejavu-sans-24-bold-b248"])
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps ${fixture} painting bounded and atomic on ${failure}`, async t => {
  const input = fixture === "direct-baseline" ? baselineInput('<w:vertAlign w:val="baseline"/>')
    : new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("existing PDF"), scratch = new Set<unknown>();
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes(fixture === "docx-body-tracking-layout/body" ? "103.492" : "/Embedded")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "embedded font painting reached");
    assert.equal(scratch.size, 0); assert.ok(largestRead <= 16384); assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});

for (const route of ["sync", "command"] as const)
for (const effect of ["shadow", "emboss", "imprint"] as const)
it(`keeps body ${effect} paint aligned with integer glyph advances (${route})`, async () => {
  const input = createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:${effect}/></w:rPr><w:t>tttttttt</w:t></w:r></w:p></w:body></w:document>`)});
  const display = await convert(input, route);
  const glyphs = display.glyphs.filter(g => g.actualText !== ""), shadows = display.glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.length, glyphs.length);
  assert.equal(display.paths.length, 0);
  const offset = effect === "shadow" ? 0.5 : effect === "emboss" ? 0.3 : -0.3;
  for (const [index, shadow] of shadows.entries()) {
    assert.equal(shadow.charCode, glyphs[index]!.charCode);
    assert.ok(Math.abs(shadow.matrix[4] - glyphs[index]!.matrix[4] - offset) < 0.00001);
    assert.ok(Math.abs(shadow.baselineY - glyphs[index]!.baselineY + offset) < 0.00001);
  }
  assert.equal(glyphs.map(g => g.unicode).join(""), "tttttttt");
  for (let i = 0; i < glyphs.length; i++) {
    assert.ok(Math.abs(glyphs[i]!.matrix[4] - glyphs[0]!.matrix[4] - i * 3.324) < 0.00001);
  }
});
