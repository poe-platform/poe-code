import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {renderDocxStory, type DocxStoryPart} from "./docx-stories.js";
import references from "./fixtures/docx-odt-story-sequence/pdf.json" with {type: "json"};
import sharedHeaders from "./fixtures/docx-pdf-shared-header-sequence/pdf.json" with {type: "json"};
import sharedFooters from "./fixtures/docx-pdf-shared-footer-sequence/pdf.json" with {type: "json"};
import repeats from "./fixtures/docx-odt-sequence-repeat/pdf.json" with {type: "json"};
import formats from "./fixtures/docx-odt-sequence-format/pdf.json" with {type: "json"};
import restarts from "./fixtures/docx-odt-sequence-restart/pdf.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: PDF evaluates independent named SEQ
// fields (explicit ARABIC increment/restart/repeat controls) while TXT retains their stale presentation.
// ROMAN/roman/ALPHABETIC on one Figure counter renders I/ii/C. Explanatory
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: FIELD_SEQ in
// DomainMapper_Impl.cxx and SwSetExpField::SetValue in expfld.cxx.
// Shared footer names continue 1/1/2 as 3/2/4 on both pages; renaming only
// footer masters leaves independent 1/1/2 counters. Header ordering follows the
// end of the first body paragraph: a leading plain paragraph or two body fields
// in that paragraph changes the shared stream. No live oracle in tests.
for (const reference of [...references, ...sharedFooters, ...sharedHeaders, ...[...restarts, ...repeats, ...formats].filter(reference => reference.story !== "body")]) it(`evaluates named story SEQ fields once across repeated PDF pages: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${reference.name.startsWith("roman-") ? "docx-odt-sequence-format" : reference.name.startsWith("body-footer-") ? "docx-pdf-shared-footer-sequence" : reference.name.startsWith("body-") ? "docx-pdf-shared-header-sequence" : reference.name.startsWith("repeat-") ? "docx-odt-sequence-repeat" : reference.name.startsWith("restart-") ? "docx-odt-sequence-restart" : "docx-odt-story-sequence"}/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, reference.pages.length);
    for (const [index, expected] of reference.pages.entries()) {
      const actual = pdf.getPage(index).extractText().trim().split("\n").filter(Boolean), lines = expected.split("\n").filter(Boolean);
      if (reference.name.startsWith("body-")) assert.deepEqual(actual, lines);
      else assert.deepEqual(actual.sort(), lines.sort());
    }
    for (const [index, origins] of reference.origins.entries()) {
      const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
      const starts = glyphs.filter(glyph => glyph.unicode === "C" && (!reference.name.startsWith("roman-") || Math.abs(glyph.matrix[4] - 90.1) < 0.051));
      assert.equal(starts.length, origins.length);
      for (const [line, origin] of origins.entries()) {
        // Inline caption starts retain the existing 0.06pt run-advance rounding;
        // paragraph origins still match within one twip.
        const inline = line > 0 && origins[line - 1]![1] === origin[1];
        assert.ok(Math.abs(starts[line]!.matrix[4] - origin[0]!) < (inline ? 0.061 : 0.051));
        assert.ok(Math.abs(page.height - starts[line]!.baselineY - origin[1]!) < 0.051);
      }
      const ends = glyphs.filter(glyph => glyph.unicode === "E");
      assert.equal(ends.length, reference.ends[index]!.length);
      for (const [line, x] of reference.ends[index]!.entries()) assert.ok(Math.abs(ends[line]!.matrix[4] - x) < 0.051);
      assert.ok(glyphs.every(glyph => glyph.fontSize === 12));
    }
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    const bodyCache = reference.name === "body-header-twofirst" ? "Caption 1: 77 End. | Caption 2: 88 End.\nCaption 3: 99 End.\n"
      : `${reference.name === "body-header-prefix" ? "Lead.\n" : ""}Caption 1: 77 End.\nCaption 2: 88 End.\nCaption 3: 99 End.\n`;
    assert.deepEqual(files.get("/source.txt"), encode(`\ufeff${reference.name.startsWith("body-") ? bodyCache : "Body page one.\n"}Body page two.\n`));
    if (reference.name.startsWith("body-")) {
      const odt = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
      assert.equal(odt.exitCode, 0, odt.stderr);
      const entries = readZipArchiveEntries(files.get("/source.odt")!);
      function* fields(node: XmlElement): Generator<XmlElement> {
        if (node.name === "text:sequence") yield node;
        for (const child of node.children) yield* fields(child);
      }
      for (const part of ["content.xml", "styles.xml"]) {
        const sequences = [...fields(parseXml(decode(entries.get(part)), {retainContent: true}))];
        assert.deepEqual(sequences.map(node => node.content.map(part => part.kind === "text" ? part.text : "").join("")), part === "styles.xml" && reference.name === "body-both-same" ? ["77", "88", "99", "77", "88", "99"] : ["77", "88", "99"]);
      }
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(name: string, complex: boolean, cache = "77", format = "ARABIC") {
  const instruction = `SEQ ${name} \\* ${format}`, style = '<w:b/><w:color w:val="008000"/>';
  const cached = run(cache.slice(0, 1), style) + run(cache.slice(1), style);
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cached}<w:r><w:rPr>${style}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cached}</w:fldSimple>`;
}
function document(header: string, body = run("Body"), width = 6000, repeatedReference = false) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${body}</w:p><w:p><w:r><w:br w:type="page"/></w:r>${run("Second")}</w:p><w:sectPr>${repeatedReference ? '<w:headerReference w:type="first" r:id="h"/><w:titlePg/>' : ""}<w:headerReference w:type="default" r:id="h"/><w:pgSz w:w="${width}" w:h="12000"/><w:pgMar w:left="400" w:right="400" w:top="3000" w:bottom="400" w:header="400"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="h" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/></Relationships>'),
    "word/header.xml": encode(`<w:hdr ${ns}>${header}</w:hdr>`)
  });
}
async function convert(input: Uint8Array) {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  const pdf = PdfDocument.load(files.get("/source.pdf")!);
  assert.equal(pdf.pageCount, 2);
  return pdf;
}

// These controls exercise layout/state invariants, not unrecorded same-name
// interactions between separate stories or between a story and the body.
for (const complex of [false, true]) it(`keeps story names independent of distinct body names and counts through table probes (${complex})`, async () => {
  const cell = (name: string) => `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p>${field(name, complex)}</w:p></w:tc>`;
  const header = `<w:p>${run("Start ")}${field("Figure \\r 7", complex)}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid><w:tr>${cell("Figure \\c")}${cell("Table")}${cell("Figure")}</w:tr></w:tbl><w:p>${field("Figure", complex)}${run(" End")}</w:p>`;
  const pdf = await convert(document(header, run("Body ") + field("BodyCaption", complex) + run(" ") + field("BodyCaption", complex)));
  for (let index = 0; index < 2; index++) {
    const text = pdf.getPage(index).extractText();
    assert.ok(text.includes(index ? "Second" : "Body 1 2"), text);
    const values = pdf.getPage(index).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY > 450 && ["1", "7", "8", "9"].includes(glyph.unicode)).map(glyph => glyph.unicode);
    assert.deepEqual(values, ["7", "7", "1", "8", "9"]);
  }
});

for (const complex of [false, true]) it(`replaces split story caches before wrapping and preserves their field formatting (${complex})`, async () => {
  const header = `<w:p>${run("Before before ")}${field("Figure \\r 12", complex, "77 stale")}${run(" after after after after after", "<w:i/>")}</w:p>`;
  const pdf = await convert(document(header, undefined, 2600));
  const first = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY > 450);
  const repeated = pdf.getPage(1).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY > 450);
  const painted = (glyphs: typeof first) => glyphs.map(({unicode, fontName, fontSize, matrix, color}) => ({unicode, fontName, fontSize, matrix, color}));
  assert.deepEqual(painted(first), painted(repeated));
  assert.equal(first.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "Beforebefore12afterafterafterafterafter");
  assert.ok(new Set(first.map(glyph => glyph.baselineY)).size > 1, "story wraps");
  const evaluated = first.find(glyph => glyph.unicode === "1")!;
  assert.ok(evaluated.fontName.includes("Bold"), evaluated.fontName);
  assert.deepEqual(evaluated.color, {r: 0, g: 128 / 255, b: 0});
  assert.ok(first.filter(glyph => glyph.unicode === "a").every(glyph => glyph.fontName.includes("Italic")));
});
// Reduced anchor controls use arbitrary names, restarts, table probes and a
// first/default reference to one authored header, with both field encodings.
for (const complex of [false, true]) for (const lead of [false, true])
it(`shares named header counters at the body paragraph end (${complex}, lead ${lead})`, async () => {
  const cell = (name: string) => `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p>${field(name, complex)}</w:p></w:tc>`;
  const header = `<w:p>${run("Start ")}${field("Chapter_42", complex)}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid><w:tr>${cell("Ledger_9")}${cell("Chapter_42 \\r -3")}</w:tr></w:tbl><w:p>${field("Chapter_42", complex)}${run(" End")}</w:p>`;
  const body = `${lead ? run("Lead") + "</w:p><w:p>" : ""}${field("Chapter_42 \\r 9", complex)}${run(" ")}${field("Ledger_9", complex)}</w:p><w:p>${run("Later ")}${field("Chapter_42", complex)}`;
  const pdf = await convert(document(header, body, 6000, true));
  assert.ok(pdf.getPage(0).extractText().includes(lead ? "9 2" : "9 1"));
  assert.ok(pdf.getPage(0).extractText().includes(lead ? "Later 10" : "Later -1"));
  const painted = (index: number) => pdf.getPage(index).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY > 450)
    .map(({unicode, fontName, fontSize, matrix, color}) => ({unicode, fontName, fontSize, matrix, color}));
  assert.equal(painted(0).map(glyph => glyph.unicode).join("").replaceAll(" ", ""), lead ? "Start11-3-2End" : "Start102-3-2End");
  assert.deepEqual(painted(1), painted(0));
});

// One authored footer may be referenced by both first/default pages. Table
// measurement and repeated references must reuse the same occurrence values.
for (const complex of [false, true]) it(`continues arbitrary body names through footer tables and reuses authored occurrences (${complex})`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const body = ["Chapter_42 \\r 9", "Ledger_9", "Chapter_42"].map(name => field(name, complex) + run(" ")).join("");
  const cell = (name: string) => `<w:tc><w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr><w:p>${field(name, complex)}</w:p></w:tc>`;
  const footer = `<w:p>${run("Start ")}${field("Chapter_42", complex)}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid><w:tr>${cell("Ledger_9")}${cell("Chapter_42")}</w:tr></w:tbl><w:p>${["Chapter_42 \\r -3", "Chapter_42", "Independent"].map(name => field(name, complex) + run(" ")).join("")}${run("End")}</w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${body}</w:p><w:p><w:r><w:br w:type="page"/></w:r>${run("Second")}</w:p><w:sectPr><w:footerReference w:type="first" r:id="f"/><w:footerReference w:type="default" r:id="f"/><w:titlePg/><w:pgSz w:w="6000" w:h="12000"/><w:pgMar w:left="400" w:right="400" w:top="400" w:bottom="3000" w:footer="400"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="f" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'),
    "word/footer.xml": encode(`<w:ftr ${ns}>${footer}</w:ftr>`)
  });
  const pdf = await convert(input);
  assert.ok(pdf.getPage(0).extractText().includes("9 1 10"));
  const painted = (index: number) => pdf.getPage(index).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY < 150)
    .map(({unicode, fontName, fontSize, matrix, color}) => ({unicode, fontName, fontSize, matrix, color}));
  assert.equal(painted(0).map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "Start11212-3-21End");
  assert.deepEqual(painted(1), painted(0));
});

for (const fixture of ["docx-story-autonum-nonpositive/header-simple-ROMAN", "docx-story-autonum-nonpositive/footer-complex-ROMAN", "docx-sequence-nonpositive/zero-header-roman", "docx-sequence-nonpositive/zero-footer-alpha", "docx-pdf-shared-header-sequence/body-header-same", "docx-pdf-shared-footer-sequence/body-footer-same", "docx-odt-sequence-repeat/repeat-footer-complex", "docx-odt-sequence-format/roman-footer-complex"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story sequence PDF output atomic and releases scratch storage (${fixture}, ${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.docx`, import.meta.url)));
  const saved = encode("previous PDF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (fixture.startsWith("docx-story-autonum-nonpositive/")
      ? decode(bytes).includes('"formulaFromCache":true') && decode(bytes).includes('"sequenceValue":0')
      : decode(bytes).startsWith(`word/parity-${fixture.includes("header") ? "header" : "footer"}.xml:`)) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.pdf", saved);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.pdf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});

it("uses retained sequence values for tab measurement without mutating editable caches", () => {
  const parts: DocxStoryPart<never>[] = [{alignment: "left", tabStops: [{position: 120, alignment: "right"}]},
    {text: "Before\t"}, {text: "77 stale", sequence: "Figure", sequenceValue: 12, numberFormat: "i", bold: true}, {text: " End\n"}];
  const saved = structuredClone(parts);
  const control: DocxStoryPart<never>[] = [parts[0]!, parts[1]!, {field: "PAGE", numberFormat: "roman", bold: true}, parts[3]!];
  const actual = renderDocxStory(parts, 160, 792, 12, 12);
  assert.deepEqual(actual, renderDocxStory(control, 160, 792, 12, 12));
  assert.deepEqual(actual, renderDocxStory(parts, 160, 792, 13, 13));
  assert.deepEqual(parts, saved);
});

it("rejects an unsafe sequence restart without replacing existing PDF output", async () => {
  const input = document(`<w:p>${field("Figure \\r 9007199254740992", false)}</w:p>`);
  const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX sequence value"), result.stderr);
  assert.deepEqual([...files], [["/source.docx", input], ["/source.pdf", saved]]);
});

for (const complex of [false, true]) it(`formats each repeated story occurrence on the same counter (${complex})`, async () => {
  const header = `<w:p>${field("Figure \\r 7", complex, "77", "ROMAN")}${run(" ")}${field("Figure \\c", complex, "88", "roman")}${run(" ")}${field("Figure", complex, "99", "ALPHABETIC")}${run(" ")}${field("Figure", complex)}</w:p>`;
  const pdf = await convert(document(header));
  for (let index = 0; index < 2; index++) assert.ok(pdf.getPage(index).extractText().includes("VII vii H 9"));
});

it("bounds expanded Roman story labels without replacing existing output", async () => {
  const input = document(`<w:p>${field("Figure \\r 17000000", false, "77", "ROMAN")}</w:p>`);
  const saved = encode("previous PDF"), files = new Map([["/source.docx", input], ["/source.pdf", saved]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Roman list number exceeds supported range"), result.stderr);
  assert.deepEqual([...files], [["/source.docx", input], ["/source.pdf", saved]]);
});

it("keeps numeric shared footer state after formatted body occurrences", async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-pdf-shared-footer-sequence/body-footer-same.docx", import.meta.url)));
  const entries = readZipArchiveEntries(source), body = decode(entries.get("word/document.xml"));
  const formatted = body.replaceAll("\\* ARABIC", "\\* ROMAN");
  assert.notEqual(formatted, body);
  entries.set("word/document.xml", encode(formatted));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  for (let index = 0; index < 2; index++) {
    const text = pdf.getPage(index).extractText();
    for (const caption of ["Caption 1: 3 End.", "Caption 2: 2 End.", "Caption 3: 4 End."]) assert.ok(text.includes(caption), text);
  }
  const first = pdf.getPage(0).extractText();
  for (const caption of ["Caption 1: I End.", "Caption 2: I End.", "Caption 3: II End."]) assert.ok(first.includes(caption), first);
});
