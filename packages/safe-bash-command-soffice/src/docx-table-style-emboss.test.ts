import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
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
function geometry(glyph: PdfPlacedGlyph) {
  return {text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, width: glyph.advanceWidth};
}
function embossContour(shadow: PdfPlacedGlyph, glyph: PdfPlacedGlyph, offset: number) {
  assert.equal(shadow.actualText, "");
  assert.equal(shadow.unicode, glyph.unicode);
  assert.equal(shadow.charCode, glyph.charCode);
  assert.equal(shadow.fontName, glyph.fontName);
  assert.equal(shadow.fontSize, glyph.fontSize);
  assert.deepEqual(shadow.matrix.slice(0, 4), glyph.matrix.slice(0, 4));
  assert.ok(Math.abs(shadow.matrix[4] - glyph.matrix[4] - offset) < 1e-9);
  assert.ok(Math.abs(shadow.matrix[5] - glyph.matrix[5] + offset) < 1e-9);
  assert.deepEqual(shadow.color, {r: 0, g: 0, b: 0});
  const path = shadow.outline!;
  assert.deepEqual(path.fillColor, shadow.unicode === " " ? undefined : {r: 0, g: 0, b: 0});
  assert.deepEqual(glyph.color, {r: 1, g: 1, b: 1});
  const foreground = glyph.outline!;
  assert.equal(path.segments.length, foreground.segments.length);
  for (const [index, segment] of path.segments.entries()) {
    const original = foreground.segments[index]!;
    assert.equal(segment.kind, original.kind);
    for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
      if (key in segment && key in original) {
        const value = (segment as unknown as Record<string, number>)[key]!;
        const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? offset : -offset);
        assert.ok(Math.abs(value - expected) < 0.001, `${index}/${key}: ${value} != ${expected}`);
      }
    }
  }
}

// Recorded controls: @matbee/libreoffice-converter 2.7.2, LibreOffice WASM.
// Emboss paints black relief 0.3pt right/down beneath white foreground. Compare
// artifact glyphs and their contours, matching the native reference.
for (const route of ["command", "sync"] as const)
it(`inherits supplied table-style emboss controls (${route})`, async () => {
  const pages = new Map<string, ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>>();
  for (const [variant, selected] of [["plain", []], ["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]], ["disabled", []], ["reset", [1]], ["direct-all", [0,1,2,3,4,5,6,7]]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-emboss/table-effects-more-next-emboss-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    const foreground = page.glyphs.filter(g => g.actualText !== "");
    assert.equal(foreground.map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    foreground.forEach((g, i) => assert.deepEqual(g.color, (selected as readonly number[]).includes(Math.floor(i / 8)) ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0}));
    const glyphs = foreground.filter((g, i) => (selected as readonly number[]).includes(Math.floor(i / 8)));
    const relief = page.glyphs.filter(g => g.actualText === "");
    assert.equal(page.paths.length, 0);
    assert.equal(relief.length, glyphs.length, variant);
    relief.forEach((shadow, index) => {
      embossContour(shadow, glyphs[index]!, 0.3);
      assert.ok(page.operations!.findIndex(op => op.value === shadow) < page.operations!.findIndex(op => op.value === glyphs[index]));
    });
    if (variant !== "plain") assert.deepEqual(foreground.map(geometry), pages.get("plain")!.glyphs.map(geometry), "foreground and layout preserved");
    pages.set(variant, page);
  }
  assert.deepEqual(pages.get("whole")!.glyphs.filter(g => g.actualText === ""), pages.get("direct-all")!.glyphs.filter(g => g.actualText === ""));
  assert.deepEqual(pages.get("disabled")!.glyphs.filter(g => g.actualText === ""), pages.get("plain")!.glyphs.filter(g => g.actualText === ""));
});

function authored({base = '<w:rPr><w:emboss/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', header = false, otherTable = false} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/><w:tblBorders><w:top w:val="nil"/><w:bottom w:val="nil"/><w:left w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: 4}, () => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({length: 2}, () => `<w:tc>${p('H', paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${otherTable ? `<w:tbl><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc>${p('Other')}</w:tc></w:tr></w:tbl>` : ''}${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
function selectedEmbosss(pdf: PdfDocument, selected: readonly number[], otherTable = false) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  const foreground = page.glyphs.filter(g => g.actualText !== "");
  assert.equal(foreground.map(g => g.unicode).join(""), `Before${"H".repeat(8)}${otherTable ? "Other" : ""}After`);
  const glyphs = foreground.filter(g => g.unicode === "H");
  foreground.filter(g => g.unicode !== "H").forEach(g => assert.deepEqual(g.color, {r: 0, g: 0, b: 0}));
  glyphs.forEach((g, i) => assert.deepEqual(g.color, selected.includes(i) ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0}));
  const relief = page.glyphs.filter(g => g.actualText === "");
  assert.equal(page.paths.length, 0);
  assert.equal(relief.length, selected.length, "only selected cells paint emboss glyphs");
  selected.forEach((cell, index) => {
    embossContour(relief[index]!, glyphs[cell]!, 0.3);
    assert.ok(page.operations!.findIndex(op => op.value === relief[index]) < page.operations!.findIndex(op => op.value === glyphs[cell]));
  });
}
const conditional = (value: string, region = "firstRow") => `<w:tblStylePr w:type="${region}"><w:rPr><w:emboss w:val="${value}"/></w:rPr></w:tblStylePr>`;
for (const route of ["command", "sync"] as const) {
  for (const [label, options, selected] of [
    ["parent inheritance", {}, [0,1,2,3,4,5,6,7]],
    ["per-style default reset", {defaults: '<w:emboss w:val="0"/>'}, []],
    ["derived value above default", {defaults: '<w:emboss w:val="0"/>', derived: '<w:rPr><w:emboss/></w:rPr>'}, [0,1,2,3,4,5,6,7]],
    ["default preserves conditional inheritance", {defaults: '<w:emboss w:val="false"/>', base: conditional('1')}, [0,1]],
    ["explicit selection", {base: conditional('true'), look: 'w:val="0600" w:firstRow="true"'}, [0,1]],
    ["explicit disabled", {base: conditional('on'), look: 'w:val="0620" w:firstRow="off"'}, []],
    ["whole reset", {derived: '<w:rPr><w:emboss w:val="off"/></w:rPr>'}, []],
    ["direct reset", {run: '<w:emboss w:val="0"/>'}, []],
    ["direct enable above default", {defaults: '<w:emboss w:val="0"/>', run: '<w:emboss/>'}, [0,1,2,3,4,5,6,7]],
    ["paragraph reset", {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:emboss w:val="false"/></w:rPr></w:style>'}, []],
    ["character reset", {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:emboss w:val="off"/></w:rPr></w:style>'}, []],
    ["paragraph enable", {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:emboss/></w:rPr></w:style>'}, [0,1,2,3,4,5,6,7]],
    ["character enable", {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:emboss/></w:rPr></w:style>'}, [0,1,2,3,4,5,6,7]],
    ["interior headers", {base: conditional('1'), header: true, look: 'w:firstRow="0"'}, [2,3,4,5]],
    ["overlapping regions", {base: '<w:rPr><w:emboss/></w:rPr>' + conditional('0', 'firstCol') + conditional('1', 'nwCell'), look: 'w:val="06a0"', otherTable: true}, [0,1,3,5,7]]
  ] as const) it(`resolves emboss ${label} (${route})`, async () => {
    selectedEmbosss(await convert(authored(options), route), selected, 'otherTable' in options);
  });
}

const regions = [
  ["wholeTable", "0600", [0,1,2,3,4,5,6,7]], ["firstRow", "0620", [0,1]], ["lastRow", "0640", [6,7]],
  ["firstCol", "0680", [0,2,4,6]], ["lastCol", "0700", [1,3,5,7]],
  ["band1Horz", "0400", [0,1,4,5]], ["band2Horz", "0400", [2,3,6,7]],
  ["band1Vert", "0200", [0,2,4,6]], ["band2Vert", "0200", [1,3,5,7]],
  ["nwCell", "06a0", [0]], ["neCell", "0720", [1]], ["swCell", "06c0", [6]], ["seCell", "0740", [7]]
] as const;
for (const route of ["command", "sync"] as const)
for (const mode of ["inherited", "disabled", "direct reset", "conditional reset", "derived reset"] as const)
it(`resolves emboss regions with ${mode} (${route})`, async () => {
  for (const [region, mask, selected] of regions) {
    if (mode !== "inherited" && mode !== "conditional reset" && region !== "firstRow"
      && !(mode === "disabled" && region === "wholeTable")) continue;
    const reset = mode === "conditional reset";
    const input = authored({
      base: reset ? '<w:rPr><w:emboss/></w:rPr>' + conditional("false", region) : conditional("1", region),
      derived: mode === "derived reset" ? conditional("off", region) : "",
      defaults: reset ? "" : '<w:emboss w:val="0"/>',
      look: `w:val="${mode === "disabled" ? "0600" : mask}"`,
      run: mode === "direct reset" ? '<w:emboss w:val="0"/>' : ""
    });
    const cells = Array.from({length: 8}, (_, i) => i).filter(i => reset ? !(selected as readonly number[]).includes(i) : mode === "inherited" ? (selected as readonly number[]).includes(i) : mode === "disabled" && region === "wholeTable");
    selectedEmbosss(await convert(input, route), cells);
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style emboss bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:emboss/></w:rPr></w:tblStylePr>', look: 'w:val="0200"'});
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, written = 0, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    written += bytes.length;
    if (written > 2048) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("table style storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "retained storage reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
