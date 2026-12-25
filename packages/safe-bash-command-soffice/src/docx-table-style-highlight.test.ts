import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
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
  return {text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, color: glyph.color, width: glyph.advanceWidth};
}
function highlightContour(path: PdfEvaluatedPath, glyph: PdfPlacedGlyph, width = glyph.advanceWidth, tolerance = 0.001) {
  assert.deepEqual(path.fillColor, {r: 1, g: 1, b: 0});
  const points = path.segments.flatMap(s => s.kind === "rect" ? [[s.x, s.y], [s.x + s.width, s.y + s.height]] : s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
  const left = Math.min(...points.map(p => p[0]!)), right = Math.max(...points.map(p => p[0]!));
  const bottom = Math.min(...points.map(p => p[1]!)), top = Math.max(...points.map(p => p[1]!));
  assert.ok(Math.abs(left + 0.1 - glyph.matrix[4]) < 0.001);
  assert.ok(Math.abs(right - left - width) < tolerance, "highlight follows text width, not cell width");
  assert.ok(bottom < glyph.baselineY && top > glyph.baselineY);
}

// Recorded @matbee/libreoffice-converter 2.7.2 controls: 0/8/2/0/1/8 yellow rectangles.
for (const route of ["command", "sync"] as const)
it(`inherits supplied table-style highlight controls (${route})`, async () => {
  const pages = new Map<string, ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>>();
  for (const [variant, selected] of [["plain", []], ["whole", [0,1,2,3,4,5,6,7]], ["firstRow", [0,1]], ["disabled", []], ["reset", [1]], ["direct-all", [0,1,2,3,4,5,6,7]]] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-style-highlight/table-effects-more-next-highlight-${variant}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0).evaluateDisplayList();
    assert.equal(page.glyphs.map(g => g.unicode).join(""), "Mix Ab12".repeat(8));
    const glyphs = selected.map(cell => page.glyphs[cell * 8]!);
    const paths = page.paths.filter(p => p.fillColor);
    assert.equal(paths.length, glyphs.length, variant);
    // Native 720-DPI bounds: logical highlight width is rounded separately from glyph advances.
    paths.forEach((path, index) => highlightContour(path, glyphs[index]!, 49.95, 0.1));
    if (variant !== "plain") assert.deepEqual(page.glyphs.map(geometry), pages.get("plain")!.glyphs.map(geometry), "foreground and layout preserved");
    pages.set(variant, page);
  }
  assert.deepEqual(pages.get("whole")!.paths, pages.get("direct-all")!.paths);
  assert.deepEqual(pages.get("disabled")!.paths, pages.get("plain")!.paths);
});

function authored({base = '<w:rPr><w:highlight w:val="yellow"/></w:rPr>', derived = '', look = 'w:val="0620"', paragraph = '', run = '', definitions = '', defaults = '', header = false, otherTable = false} = {}) {
  const p = (text: string, properties = '', runProperties = '') => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${runProperties}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    'word/document.xml': encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p('Before')}<w:tbl><w:tblPr><w:tblStyle w:val="Derived"/><w:tblLook ${look}/><w:tblBorders><w:top w:val="nil"/><w:bottom w:val="nil"/><w:left w:val="nil"/><w:right w:val="nil"/><w:insideH w:val="nil"/><w:insideV w:val="nil"/></w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: 4}, () => `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${Array.from({length: 2}, () => `<w:tc>${p('H', paragraph, run)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>${otherTable ? `<w:tbl><w:tblGrid><w:gridCol w:w="1800"/></w:tblGrid><w:tr><w:tc>${p('Other')}</w:tc></w:tr></w:tbl>` : ''}${p('After')}</w:body></w:document>`),
    'word/styles.xml': encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${defaults}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Base">${base}</w:style><w:style w:type="table" w:styleId="Derived"><w:basedOn w:val="Base"/>${derived}</w:style>${definitions}</w:styles>`)
  });
}
function selectedHighlights(pdf: PdfDocument, selected: readonly number[], otherTable = false) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), `Before${"H".repeat(8)}${otherTable ? "Other" : ""}After`);
  const glyphs = page.glyphs.filter(g => g.unicode === "H");
  const paths = page.paths.filter(p => p.fillColor);
  assert.equal(paths.length, selected.length, "only selected cells paint highlights");
  selected.forEach((cell, index) => highlightContour(paths[index]!, glyphs[cell]!));
}
const conditional = (value: string, region = "firstRow") => `<w:tblStylePr w:type="${region}"><w:rPr><w:highlight w:val="${value}"/></w:rPr></w:tblStylePr>`;
for (const route of ["command", "sync"] as const) {
  for (const [label, options, selected] of [
    ["parent inheritance", {}, [0,1,2,3,4,5,6,7]],
    ["per-style default reset", {defaults: '<w:highlight w:val="none"/>'}, []],
    ["derived value above default", {defaults: '<w:highlight w:val="none"/>', derived: '<w:rPr><w:highlight w:val="yellow"/></w:rPr>'}, [0,1,2,3,4,5,6,7]],
    ["default preserves conditional inheritance", {defaults: '<w:highlight w:val="none"/>', base: conditional('yellow')}, [0,1]],
    ["explicit selection", {base: conditional('yellow'), look: 'w:val="0600" w:firstRow="true"'}, [0,1]],
    ["explicit disabled", {base: conditional('yellow'), look: 'w:val="0620" w:firstRow="off"'}, []],
    ["whole reset", {derived: '<w:rPr><w:highlight w:val="none"/></w:rPr>'}, []],
    ["direct reset", {run: '<w:highlight w:val="none"/>'}, []],
    ["direct enable above default", {defaults: '<w:highlight w:val="none"/>', run: '<w:highlight w:val="yellow"/>'}, [0,1,2,3,4,5,6,7]],
    ["paragraph reset", {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:highlight w:val="none"/></w:rPr></w:style>'}, []],
    ["character style does not reset highlight", {run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:highlight w:val="none"/></w:rPr></w:style>'}, [0,1,2,3,4,5,6,7]],
    ["paragraph enable", {paragraph: '<w:pStyle w:val="P"/>', definitions: '<w:style w:type="paragraph" w:styleId="P"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style>'}, [0,1,2,3,4,5,6,7]],
    ["character highlight remains ignored", {base: "", run: '<w:rStyle w:val="C"/>', definitions: '<w:style w:type="character" w:styleId="C"><w:name w:val="C"/><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:style>'}, []],
    ["interior headers", {base: conditional('yellow'), header: true, look: 'w:firstRow="0"'}, [2,3,4,5]],
    ["overlapping regions", {base: '<w:rPr><w:highlight w:val="yellow"/></w:rPr>' + conditional('none', 'firstCol') + conditional('yellow', 'nwCell'), look: 'w:val="06a0"', otherTable: true}, [0,1,3,5,7]]
  ] as const) it(`resolves highlight ${label} (${route})`, async () => {
    selectedHighlights(await convert(authored(options), route), selected, 'otherTable' in options);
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
it(`resolves highlight regions with ${mode} (${route})`, async () => {
  for (const [region, mask, selected] of regions) {
    if (mode !== "inherited" && mode !== "conditional reset" && region !== "firstRow"
      && !(mode === "disabled" && region === "wholeTable")) continue;
    const reset = mode === "conditional reset";
    const input = authored({
      base: reset ? '<w:rPr><w:highlight w:val="yellow"/></w:rPr>' + conditional("none", region) : conditional("yellow", region),
      derived: mode === "derived reset" ? conditional("none", region) : "",
      defaults: reset ? "" : '<w:highlight w:val="none"/>',
      look: `w:val="${mode === "disabled" ? "0600" : mask}"`,
      run: mode === "direct reset" ? '<w:highlight w:val="none"/>' : ""
    });
    const cells = Array.from({length: 8}, (_, i) => i).filter(i => reset ? !(selected as readonly number[]).includes(i) : mode === "inherited" ? (selected as readonly number[]).includes(i) : mode === "disabled" && region === "wholeTable");
    selectedHighlights(await convert(input, route), cells);
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps table-style highlight bounded and atomic on ${failure} (${route})`, async t => {
  const input = authored({base: '<w:tblStylePr w:type="band1Vert"><w:rPr><w:highlight w:val="yellow"/></w:rPr></w:tblStylePr>', look: 'w:val="0200"'});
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
