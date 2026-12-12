import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/notes-pages/notes.pptx", import.meta.url)));
const enabled = {ExportNotesPages: {type: "boolean", value: "true"}};
const only = {...enabled, ExportOnlyNotesPages: {type: "boolean", value: "true"}};
const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const rels = (body: string) => encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`);
const rel = (id: string, type: string, target: string) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const placement = (x: number, y: number, width: number, height: number) => `<p:spPr><a:xfrm><a:off x="${x * 12700}" y="${y * 12700}"/><a:ext cx="${width * 12700}" cy="${height * 12700}"/></a:xfrm></p:spPr>`;
const shape = (type: string, text: string, geometry = "", paragraphs = `<a:p><a:r><a:t>${text}</a:t></a:r></a:p>`) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name=""/><p:nvPr><p:ph type="${type}"/></p:nvPr></p:nvSpPr>${geometry}<p:txBody><a:bodyPr/>${paragraphs}</p:txBody></p:sp>`;
function deck(hidden = false, localPlacement = false, declared = true, notesParagraphs?: string) {
  const files: Record<string, Uint8Array> = {
    "ppt/presentation.xml": encode(`<p:presentation ${namespaces}>${declared ? '<p:sldIdLst><p:sldId id="258" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst>' : ''}<p:sldSz cx="9144000" cy="6858000"/><p:notesSz cx="7620000" cy="10160000"/></p:presentation>`),
    "ppt/_rels/presentation.xml.rels": rels(rel("first", "slide", "slides/slide1.xml") + rel("second", "slide", "slides/slide2.xml")),
    "ppt/notesMasters/master.xml": encode(`<p:notesMaster ${namespaces}><p:cSld><p:spTree>${shape("sldImg", "", placement(60, 80, 360, 270))}${shape("body", "MASTER PROMPT", placement(70, 400, 450, 300))}</p:spTree></p:cSld></p:notesMaster>`)
  };
  for (const id of [1, 2]) {
    files[`ppt/slides/slide${id}.xml`] = encode(`<p:sld ${namespaces} ${hidden && id === 1 ? 'show="0"' : ''}><p:cSld><p:spTree>${shape("title", `SLIDE ${id}`, placement(40, 40, 500, 100))}</p:spTree></p:cSld></p:sld>`);
    // Deliberately use relationship targets unrelated to the slide's filename.
    files[`ppt/slides/_rels/slide${id}.xml.rels`] = rels(rel("notes", "notesSlide", `../notesSlides/speaker${3 - id}.xml`));
    files[`ppt/notesSlides/speaker${3 - id}.xml`] = encode(`<p:notes ${namespaces}><p:cSld><p:spTree>${shape("sldImg", "", localPlacement ? placement(100, 120, 288, 216) : "")}${shape("body", `SPEAKER ${id}`, localPlacement ? placement(110, 460, 400, 200) : "", notesParagraphs)}</p:spTree></p:cSld></p:notes>`);
    files[`ppt/notesSlides/_rels/speaker${3 - id}.xml.rels`] = rels(rel("master", "notesMaster", "../notesMasters/master.xml"));
  }
  return createStoredZipArchive(files);
}

async function convert(input: Uint8Array, filter: Record<string, unknown> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--convert-to", `pdf:impress_pdf_Export:${JSON.stringify(filter)}`, "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

it("exports the supplied slide and a separate portrait notes page like LibreOffice WASM", async () => {
  const reference = PdfDocument.load(readFileSync(new URL("./fixtures/notes-pages/wasm-notes.pdf", import.meta.url)));
  const actual = await convert(fixture, enabled);
  assert.equal(actual.pageCount, reference.pageCount);
  for (let index = 0; index < 2; index++) {
    assert.equal(actual.getPage(index).width, reference.getPage(index).width);
    assert.equal(actual.getPage(index).height, reference.getPage(index).height);
    assert.ok(actual.getPage(index).extractText().includes("SLIDE marker"));
    assert.equal(actual.getPage(index).extractText().includes("SPEAKER note marker"), index === 1);
  }
  assert.ok(actual.getPage(1).evaluateDisplayList().paths.some(path => path.strokeColor && path.segments.some(segment =>
    segment.kind === "rect" && segment.x === 90 && segment.y === 396 && segment.width === 360 && segment.height === 270)), "notes thumbnail retains its visible frame");
});

for (const filter of [{}, {ExportNotesPages: false}, {ExportNotesPages: {type: "boolean", value: "false"}}, {ExportOnlyNotesPages: true}])
  it(`keeps ordinary slides when notes export is disabled: ${JSON.stringify(filter)}`, async () => {
    const pdf = await convert(deck(), filter);
    assert.equal(pdf.pageCount, 2);
    assert.equal(pdf.getPage(0).width, 720);
    assert.ok(!pdf.extractText().includes("SPEAKER"));
  });

for (const notesOnly of [false, true]) for (const declared of [false, true])
  it(`keeps distinct notes in source order (only=${notesOnly}, declared=${declared})`, async () => {
    const pdf = await convert(deck(false, false, declared), notesOnly ? only : enabled);
    const order = declared ? [2, 1] : [1, 2];
    assert.equal(pdf.pageCount, notesOnly ? 2 : 4);
    for (const [index, id] of order.entries()) {
      if (!notesOnly) assert.equal(pdf.getPage(index).extractText().trim(), `SLIDE ${id}`);
      const page = pdf.getPage(index + (notesOnly ? 0 : 2));
      assert.equal(page.width, 600); assert.equal(page.height, 800);
      assert.ok(page.extractText().includes(`SLIDE ${id}`));
      assert.ok(page.extractText().includes(`SPEAKER ${id}`));
      assert.ok(!page.extractText().includes(`SPEAKER ${3 - id}`));
      assert.ok(!page.extractText().includes("MASTER PROMPT"));
    }
  });

for (const local of [false, true]) it(`preserves ${local ? "local" : "inherited"} thumbnail and notes placement`, async () => {
  const pdf = await convert(deck(false, local), only);
  // The thumbnail is real slide content, scaled and translated into its notes placeholder.
  const content = new TextDecoder().decode(pdf.save());
  assert.ok(content.includes(local ? "0.4 0 0 0.4 100 464 cm" : "0.5 0 0 0.5 60 450 cm"));
  assert.ok(content.includes(local ? "117.2 318.4 Tm" : "77.2 378.4 Tm"));
});

for (const notesOnly of [false, true]) it(`applies page range to matching slides and notes (only=${notesOnly})`, async () => {
  const pdf = await convert(deck(), {...notesOnly ? only : enabled, PageRange: {type: "string", value: "2,1"}});
  assert.equal(pdf.pageCount, notesOnly ? 2 : 4);
  const expected = notesOnly ? [1, 2] : [1, 2, 1, 2];
  expected.forEach((id, index) => {
    const page = pdf.getPage(index), notes = notesOnly || index >= 2;
    assert.ok(page.extractText().includes(`SLIDE ${id}`));
    assert.equal(page.extractText().includes(`SPEAKER ${id}`), notes);
    assert.deepEqual([page.width, page.height], notes ? [600, 800] : [720, 540]);
  });
  const second = await convert(deck(), {...notesOnly ? only : enabled, PageRange: "2"});
  assert.equal(second.pageCount, notesOnly ? 1 : 2);
  assert.ok(!second.extractText().includes("SLIDE 2"));
  assert.ok(second.extractText().includes("SPEAKER 1"));
});

for (const notesOnly of [false, true]) for (const local of [false, true])
  it(`aligns each notes paragraph within its ${local ? "local" : "inherited"} frame (only=${notesOnly})`, async () => {
    const paragraphs = [["l", "Left"], ["ctr", "Center"], ["r", "Right"], ["", "Default"], ["l", "Reset"]] as const;
    const body = paragraphs.map(([alignment, label]) => `<a:p><a:pPr${alignment ? ` algn="${alignment}"` : ""}/><a:r><a:rPr sz="1800"/><a:t>${label}</a:t></a:r><a:r><a:rPr sz="2400"/><a:t>W</a:t></a:r><a:br/><a:r><a:rPr sz="1200"/><a:t>ii</a:t></a:r></a:p>`).join("");
    const pdf = await convert(deck(false, local, true, body), {...notesOnly ? only : enabled, PageRange: "2"});
    assert.equal(pdf.pageCount, notesOnly ? 1 : 2);
    const page = pdf.getPage(notesOnly ? 0 : 1), glyphs = page.evaluateDisplayList().glyphs;
    assert.ok(page.extractText().includes("SLIDE 1"), "notes retain the selected slide thumbnail");
    if (!notesOnly) assert.equal(pdf.getPage(0).extractText().trim(), "SLIDE 1");
    const left = (local ? 110 : 70) + 7.2, width = (local ? 400 : 450) - 14.4;
    const text = glyphs.map(glyph => glyph.unicode).join("");
    for (const [alignment, label] of paragraphs) {
      const start = text.indexOf(label + "Wii");
      assert.ok(start >= 0, `missing paragraph ${label}`);
      const lines = [glyphs.slice(start, start + label.length + 1), glyphs.slice(start + label.length + 1, start + label.length + 3)];
      const widths = [measureStandard14TextWidth(label, "Helvetica", 18) + measureStandard14TextWidth("W", "Helvetica", 24), measureStandard14TextWidth("ii", "Helvetica", 12)];
      for (const [index, line] of lines.entries()) {
        const measured = widths[index]!, expected = left + (width - measured) * (alignment === "r" ? 1 : alignment === "ctr" ? 0.5 : 0);
        assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.001, `${label} line ${index}: expected x=${expected}, got ${line[0]!.matrix[4]}`);
        assert.ok(Math.abs(line.at(-1)!.matrix[4] + line.at(-1)!.advanceWidth - expected - measured) < 0.001, `${label} right edge follows glyph advances`);
      }
      assert.ok(lines[1]![0]!.baselineY < lines[0]![0]!.baselineY);
    }
  });

for (const alignment of ["l", "ctr", "r"]) it(`aligns each wrapped notes line (${alignment})`, async () => {
  const words = "Wide words ".repeat(8).trim();
  const pdf = await convert(deck(false, true, true, `<a:p><a:pPr algn="${alignment}"/><a:r><a:rPr sz="1800"/><a:t>${words}</a:t></a:r></a:p>`), only);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.fontSize === 18);
  const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
  assert.ok(baselines.length > 1, "notes must wrap into several lines");
  for (const baseline of baselines) {
    const line = glyphs.filter(glyph => glyph.baselineY === baseline);
    const measured = measureStandard14TextWidth(line.map(glyph => glyph.unicode).join(""), "Helvetica", 18);
    const expected = 117.2 + (400 - 14.4 - measured) * (alignment === "r" ? 1 : alignment === "ctr" ? 0.5 : 0);
    assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.001, `expected x=${expected}, got ${line[0]!.matrix[4]}`);
  }
});

it("uses the same hidden-slide selection for ordinary and notes pages", async () => {
  const pdf = await convert(deck(true), enabled);
  assert.equal(pdf.pageCount, 2);
  assert.ok(!pdf.extractText().includes("SLIDE 1"));
  assert.ok(!pdf.extractText().includes("SPEAKER 1"));
  assert.equal((await convert(deck(true), {...enabled, ExportHiddenSlides: true})).pageCount, 4);
  assert.equal((await convert(deck(true), {...enabled, PageRange: "1"})).pageCount, 2);
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves source and existing output on notes ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.pptx", deck()); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancellation") controller.abort();
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--convert-to", `pdf:impress_pdf_Export:${JSON.stringify(enabled)}`, "/input.pptx"]),
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), deck());
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});

it("exports notes through the asynchronous TypeScript API", async () => {
  const input = deck(), files = new Map([["/input.pptx", input]]);
  const result = await runSofficeCli(["--convert-to", `pdf:impress_pdf_Export:${JSON.stringify(only)}`, "/input.pptx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.ok(pdf.getPage(0).extractText().includes("SPEAKER 2"));
  assert.ok(pdf.getPage(1).extractText().includes("SPEAKER 1"));
  assert.deepEqual(files.get("/input.pptx"), input);
});
