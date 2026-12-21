import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Kind = "body" | "footnote" | "endnote" | "table";
type Mode = "command" | "sync" | "file" | "async";
function fixture(kind: Kind, underline: string, scenario = "spaces", shaped = false) {
  const property = `<w:u w:val="${underline}"/>${scenario === "tracking" ? '<w:spacing w:val="-40"/>' : ""}${scenario === "superscript" || scenario === "subscript" ? `<w:vertAlign w:val="${scenario}"/>` : ""}`;
  const content = scenario === "inheritance" ? run("HH HH", '<w:rStyle w:val="Child"/>') + run("Plain", '<w:rStyle w:val="Child"/><w:u w:val="none"/>')
    : scenario === "tabs" ? run("HH", property) + `<w:r><w:rPr>${property}</w:rPr><w:tab/></w:r>` + run("HH", property)
    : run(scenario === "wrap" ? "HH HH ".repeat(8).trimEnd() : scenario === "spaces" ? "HH  HH\u00a0HH" : "HH HH", property);
  const paragraph = `<w:p><w:pPr>${shaped ? "<w:bidi/>" : ""}</w:pPr>${kind === "body" || kind === "table" ? "" : `<w:r><w:${kind}Ref/></w:r>`}${content}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body>${kind === "table" ? `<w:tbl><w:tblPr><w:tblW w:w="3240" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="3240"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="3240" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl>` : kind === "body" ? paragraph : `<w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="6120" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${property}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`,
    ...(kind === "body" || kind === "table" ? {} : {
      "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
      [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1">${paragraph}</w:${kind}></w:${kind}s>`
    })
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
async function convert(input: Uint8Array, mode: Mode) {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let output: Uint8Array;
  if (mode === "command" || mode === "file") {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    output = await readFuseFile(fs, "/input.pdf");
  } else {
    const files = new Map([["/input.docx", input]]);
    const result = await (mode === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/input.pdf")!;
  }
  const pdf = PdfDocument.load(output);
  return pdf.getPage(pdf.pageCount - 1).evaluateDisplayList();
}
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(({unicode, matrix, advanceWidth, fontName, fontSize, color}) => ({unicode, matrix: matrix.map(value => Math.round(value * 1e6) / 1e6), advanceWidth: Math.round(advanceWidth * 1e6) / 1e6, fontName, fontSize, color}));
function checkWords(actual: Awaited<ReturnType<typeof convert>>) {
  for (const glyph of actual.glyphs) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && Math.abs(start.y - glyph.baselineY + 1.3) < 0.01;
    });
    assert.equal(strokes.length, Number(glyph.unicode === "H"), `${JSON.stringify(glyph.unicode)} at ${middle}`);
    for (const stroke of strokes) assert.equal(stroke.strokeWidth, 0.6);
  }
}
for (const mode of ["command", "sync"] as const) for (const kind of ["body", "footnote", "endnote", "table"] as const)
for (const scenario of ["simple", "spaces", "tabs", "wrap", "inheritance"])
it(`renders DOCX word-only underlines in ${kind}: ${scenario} (${mode})`, async () => {
  const actual = await convert(fixture(kind, "words", scenario), mode), single = await convert(fixture(kind, "single", scenario), mode);
  assert.deepEqual(layout(actual), layout(single), "underline mode preserves text, fonts and glyph positions");
  assert.equal(actual.glyphs.filter(g => g.unicode === "H").length, scenario === "wrap" ? 32 : scenario === "spaces" ? 6 : 4);
  if (scenario === "wrap") assert.ok(new Set(actual.glyphs.filter(g => g.unicode === "H").map(g => g.baselineY)).size > 1);
  checkWords(actual);
  // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: two 17.3pt
  // strokes on HH HH; ordinary single underlining also paints the space.
  if (scenario === "simple") {
    const glyph = actual.glyphs.find(g => g.unicode === "H")!;
    const strokes = actual.paths.filter(p => p.segments[0]?.kind === "move" && Math.abs(p.segments[0].y - glyph.baselineY + 1.3) < 0.01);
    // The synchronous painter can split a word at glyph boundaries. Check
    // the two covered spans independently of PDF path fragmentation.
    const spans: [number, number][] = [];
    for (const stroke of strokes) {
      const [start, end] = stroke.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      const previous = spans.at(-1);
      if (previous && Math.abs(previous[1] - start.x) < 0.001) previous[1] = end.x;
      else spans.push([start.x, end.x]);
    }
    assert.equal(spans.length, 2);
    for (const [start, end] of spans) assert.ok(Math.abs(end - start - 17.3) < 0.1);
    const space = single.glyphs.find(g => g.unicode === " ")!;
    assert.ok(single.paths.some(p => {const [start, end] = p.segments; return start?.kind === "move" && end?.kind === "line" && start.x < space.matrix[4] + space.advanceWidth / 2 && end.x > space.matrix[4] + space.advanceWidth / 2 && Math.abs(start.y - space.baselineY + 1.3) < 0.01;}));
  }
});
for (const mode of ["file", "async"] as const) for (const kind of ["body", "footnote", "endnote", "table"] as const)
it(`preserves DOCX word underlines through ${mode}: ${kind}`, async () => {
  const input = fixture(kind, "words");
  assert.deepEqual(await convert(input, mode), await convert(input, "command"));
});
it("keeps shaped word underlines off spaces and uses font metrics", async () => {
  const actual = await convert(fixture("body", "words", "spaces", true), "command");
  const single = await convert(fixture("body", "single", "spaces", true), "command");
  assert.deepEqual(layout(actual), layout(single));
  checkWords(actual);
});
for (const kind of ["body", "footnote", "table", "superscript", "subscript"] as const)
for (const failure of ["input limit", "output limit", "cancel", "publish cancel"] as const)
it(`preserves word-underlined ${kind} DOCX and existing output on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = fixture(kind === "superscript" || kind === "subscript" ? "body" : kind, "words", kind === "superscript" || kind === "subscript" ? kind : kind === "table" ? "tracking" : kind === "body" ? "inheritance" : "spaces"), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) { await close.call(this); closed.add(this); });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) { used.add(this); assert.ok(size <= 16384); return read.call(this, position, size); });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) { used.add(this); assert.ok(bytes.length <= 16384); return write.call(this, position, bytes); });
  const reason = new Error("cancel word underline PDF");
  let painted = false;
  const append = RetainedPdf.prototype.append;
  if (failure === "cancel") t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes(" l") && value.includes(" RG")) { painted = true; controller.abort(reason); }
    await append.call(this, value);
  });
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: failure === "publish cancel" ? {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}} : fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure.endsWith("cancel") ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  if (failure === "cancel") assert.ok(painted);
  for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});

for (const mode of ["command", "sync"] as const) for (const alignment of ["baseline", "superscript", "subscript"])
for (const [family, size] of [["Arial", 12], ["Courier New", 24]] as const)
it(`retains default word underlines with ${family} ${size}pt ${alignment} (${mode})`, async () => {
  const input = (underline: string) => createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run("HH HH")}${run("Plain", '<w:u w:val="none"/><w:vertAlign w:val="baseline"/>')}</w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/><w:u w:val="${underline}"/><w:vertAlign w:val="${alignment}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`)
  });
  const actual = await convert(input("words"), mode), single = await convert(input("single"), mode);
  assert.deepEqual(layout(actual), layout(single));
  const lines = (display: typeof actual, glyph: typeof actual.glyphs[number]) => display.paths.filter(path => {
    // Script glyph advanceWidth includes text rise; adjacent origins give the horizontal advance.
    const next = display.glyphs[actual.glyphs.indexOf(glyph) + 1];
    const [start, end] = path.segments, middle = (glyph.matrix[4] + (next?.matrix[4] ?? glyph.matrix[4] + glyph.advanceWidth)) / 2;
    return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
  });
  for (const glyph of actual.glyphs) {
    const strokes = lines(actual, glyph);
    assert.equal(strokes.length, Number(glyph.unicode === "H"), glyph.unicode);
    if (strokes.length) {
      const control = lines(single, glyph)[0]!;
      assert.equal(strokes[0]!.strokeWidth, control.strokeWidth);
      strokes[0]!.segments.forEach((point, index) => {
        const other = control.segments[index]!;
        assert.ok((point.kind === "move" || point.kind === "line") && (other.kind === "move" || other.kind === "line"));
        assert.ok(Math.abs(point.y - other.y) < 1e-6);
        // Word-only spans have their own layout origins; single underlining
        // is a control for metrics, not a horizontal containment oracle.
      });
    }
  }
});
