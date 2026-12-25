import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-font-advances/metrics.json" with {type: "json"};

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
// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Relative advances isolate
// integer hmtx painting from the separately checked story origin and baseline.
for (const route of ["sync", "command", "async", "file"] as const)
for (const sample of measurements)
if (route === "sync" || route === "command" || sample.name === "header-arial-t" || sample.name === "footer-times-t")
it(`paints embedded story font advances: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-font-advances/${sample.name}.docx`, import.meta.url)));
  const {glyphs} = await convert(input, route);
  const story = glyphs.filter(g => sample.story === "header" ? g.baselineY > 722 : g.baselineY < 92);
  assert.equal(story.map(g => g.unicode).join(""), sample.text);
  assert.equal(glyphs.filter(g => !story.includes(g)).map(g => g.unicode).join(""), "BODY marker");
  assert.ok(Math.abs(story[0]!.matrix[4] - 90.1) < 0.0001, "independent story origin");
  for (const [index, glyph] of story.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(792 - glyph.baselineY - sample.baseline) < 0.0001, "unchanged baseline");
    const relative = glyph.matrix[4] - story[0]!.matrix[4];
    assert.ok(Math.abs(relative - sample.origins[index]!) < 0.0001,
      `glyph ${index}: relative origin ${relative}, expected ${sample.origins[index]}`);
  }
});

for (const fixture of ["docx-story-font-advances/header-arial-t"])
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps ${fixture} painting bounded and atomic on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = new TextEncoder().encode("existing PDF"), scratch = new Set<unknown>();
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Embedded")) {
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


const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
// Independent hmtx readings (2048 UPEM) and the existing layout widths for t/f/a.
const faces = [
  {family: "Arial", style: "Regular", units: [569, 569, 1139], layout: [278, 278, 556]},
  {family: "Arial", style: "Bold", units: [682, 682, 1139], layout: [333, 333, 556]},
  {family: "Arial", style: "Italic", units: [569, 569, 1139], layout: [278, 278, 556]},
  {family: "Arial", style: "BoldItalic", units: [682, 682, 1139], layout: [333, 333, 556]},
  {family: "Times New Roman", style: "Regular", units: [569, 682, 909], layout: [278, 333, 444]},
  {family: "Times New Roman", style: "Bold", units: [682, 682, 1024], layout: [333, 333, 500]},
  {family: "Times New Roman", style: "Italic", units: [569, 569, 1024], layout: [278, 278, 500]},
  {family: "Times New Roman", style: "BoldItalic", units: [569, 682, 1024], layout: [278, 333, 500]},
];
function document(story: string) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}" xmlns:r="${relationships}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="2880" w:bottom="2880" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="${relationships}/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`,
    "word/header.xml": `<w:hdr xmlns:w="${namespace}">${story}</w:hdr>`,
    "word/footer.xml": `<w:ftr xmlns:w="${namespace}">${story}</w:ftr>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["sync", "command"] as const)
it(`keeps mixed story faces, sizes and decoration endpoints (${route})`, async () => {
  const paragraphs = [9, 18].map(size => `<w:p>${faces.map(face => `<w:r><w:rPr><w:rFonts w:ascii="${face.family}"/><w:sz w:val="${size * 2}"/>${face.style.includes("Bold") ? "<w:b/>" : ""}${face.style.includes("Italic") ? "<w:i/>" : ""}<w:u w:val="single"/></w:rPr><w:t>tfa</w:t></w:r>`).join("")}</w:p>`).join("");
  const {glyphs, paths} = await convert(document(paragraphs), route);
  for (const kind of ["header", "footer"] as const) for (const size of [9, 18]) {
    const story = glyphs.filter(g => g.fontSize === size && (kind === "header" ? g.baselineY > 648 : g.baselineY < 144));
    assert.equal(story.map(g => g.unicode).join(""), "tfa".repeat(faces.length));
    let layoutX = 90, decorationEnd = 90;
    for (const [index, face] of faces.entries()) {
      let paintX = layoutX + 0.1;
      for (const [character, units] of face.units.entries()) {
        const glyph = story[index * 3 + character]!;
        const width = Math.trunc(units * 1000 / 2048) * size / 1000;
        assert.equal(glyph.fontName, (face.family === "Arial" ? "LiberationSans" : "LiberationSerif") + (face.style === "Regular" ? "" : `-${face.style}`));
        assert.ok(Math.abs(glyph.matrix[4] - paintX) < 0.00001, `mixed glyph origin ${glyph.matrix[4]}, expected ${paintX}`);
        assert.ok(Math.abs(glyph.advanceWidth - width) < 0.00001);
        paintX += width;
      }
      decorationEnd = layoutX + 0.1 + face.layout.reduce((sum, width) => sum + width, 0) * size / 1000;
      // The buffered story importer rounds formatting portions to twips.
      // Retained stories without styles/settings keep their original layout widths.
      layoutX += route === "sync" ? Math.round(face.units.reduce((sum, units) => sum + units, 0) * size / 2048 * 20) / 20
        : face.layout.reduce((sum, width) => sum + width, 0) * size / 1000;
    }
    const ends = paths.flatMap(path => path.segments.filter(segment => segment.kind === "line" && Math.abs(segment.y - story[0]!.baselineY) < 3).map(segment => segment.kind === "line" ? segment.x : 0));
    assert.ok(Math.abs(Math.max(...ends) - decorationEnd) < 0.00001, `decoration endpoint ${Math.max(...ends)}, expected ${decorationEnd}`);
  }
});

for (const route of ["sync", "command"] as const)
for (const effect of ["shadow", "emboss", "imprint"] as const)
for (const script of [false, true])
it(`keeps story ${effect} paint aligned with painted glyphs, script=${script} (${route})`, async () => {
  const story = `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="22"/><w:${effect}/>${script ? '<w:vertAlign w:val="superscript"/>' : ""}</w:rPr><w:t>tttttttt</w:t></w:r></w:p>`;
  const {glyphs, paths} = await convert(document(story), route);
  // LibreOffice paints ordinary shadows as glyphs, retaining the foreground advances.
  assert.equal(paths.length, 0);
  for (const kind of ["header", "footer"] as const) {
    const text = glyphs.filter(g => g.unicode === "t" && g.actualText !== "" && (kind === "header" ? g.baselineY > 648 : g.baselineY < 144));
    assert.equal(text.length, 8);
    const shadows = glyphs.filter(g => g.actualText === "" && (kind === "header" ? g.baselineY > 648 : g.baselineY < 144));
    assert.equal(shadows.length, 8);
    const origins = shadows.map(glyph => glyph.matrix[4]);
    for (let index = 0; index < 8; index++) {
      const advance = text[index]!.matrix[4] - text[0]!.matrix[4];
      if (!script) assert.ok(Math.abs(advance - index * 3.047) < 0.00001);
      assert.ok(Math.abs(origins[index]! - origins[0]! - advance) < 0.00001, "shadow follows its foreground glyph");
      if (effect === "shadow") {
        // Recorded LibreOffice WASM 24.8.8: regular / superscript offset and RGB.
        const offset = script ? 0.3 : 0.5;
        assert.ok(Math.abs(shadows[index]!.matrix[4] - text[index]!.matrix[4] - offset) < 0.00001);
        assert.ok(Math.abs(shadows[index]!.baselineY - text[index]!.baselineY + offset) < 0.00001);
        assert.equal(shadows[index]!.fontSize, text[index]!.fontSize);
        assert.deepEqual(shadows[index]!.color, {r: 192 / 255, g: 192 / 255, b: 192 / 255});
      }
    }
  }
});
