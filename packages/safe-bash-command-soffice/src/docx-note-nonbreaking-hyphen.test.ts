import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet, resolvePageFonts} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {DocxStoryLines} from "./docx-stories.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, story-controls wide note fixtures.
// The painted LiberationMono glyph is ASCII '-' (2048 units/em), not the
// DejaVuSansMono U+2011 fallback. FontTools recorded its actual glyph outline.
// Reference PDF SHA-256: footnote 4f9b6d4872730bec131172484224591b2fa8d7aee249207b5c79668131400e96;
// endnote ea86ddaa43ba408da5e5da0625ad1a60a0e743d39e49720e31c6f8734c49fefb.
const outline = [
  {kind: "move", x: 334 / 2048, y: 464 / 2048},
  {kind: "line", x: 334 / 2048, y: 624 / 2048},
  {kind: "line", x: 894 / 2048, y: 624 / 2048},
  {kind: "line", x: 894 / 2048, y: 464 / 2048},
  {kind: "close"}
];
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sources = {
  footnote: await readFile(new URL("./fixtures/docx-note-nonbreaking-hyphen/footnote.docx", import.meta.url)),
  endnote: await readFile(new URL("./fixtures/docx-note-nonbreaking-hyphen/endnote.docx", import.meta.url))
};

for (const story of ["footnote", "endnote"] as const) for (const kind of ["literal", "element", "ascii"] as const)
it(`paints Writer's ${story} ${kind} hyphen through the public command`, async () => {
  const entries = readZipArchiveEntries(sources[story]), name = `word/${story}s.xml`;
  entries.set(name, encode(decode(entries.get(name)).replaceAll("‑", kind === "element" ? "</w:t><w:noBreakHyphen/><w:t>" : kind === "ascii" ? "-" : "‑")));
  const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    const hyphens = glyphs.filter(g => g.unicode === "-" || g.unicode === "‑");
    assert.equal(hyphens.length, 2);
    for (const hyphen of hyphens) {
      assert.equal(hyphen.unicode, "-");
      assert.equal(hyphen.fontName.split("+").at(-1), "LiberationMono");
      assert.ok(Math.abs(hyphen.advanceWidth - 7.2) < 0.0001);
    }
    const fonts = resolvePageFonts(pdf.cos, pdf.cos.resolveDict(dictGet(page.pageDict, "Resources")));
    assert.ok([...fonts.values()].some(font => {
      try {assert.deepEqual(font.embeddedTrueType?.getGlyphOutline(45), outline); return true;} catch {return false;}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const files = new Map([["/input.docx", input]]);
    const editable = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
    assert.equal(editable.exitCode, 0, editable.stderr);
    assert.ok(decode(readZipArchiveEntries(files.get("/input.odt")!).get("content.xml")).includes(kind === "ascii" ? "Alpha-Beta" : "Alpha‑Beta"));
    assert.deepEqual(input, original);
  } finally {await fs.destroy();}
});

for (const story of ["footnote", "endnote"] as const) for (const kind of ["literal", "element"])
it(`paints the ${story} ${kind} hyphen through buffered PDF conversion`, () => {
  const entries = readZipArchiveEntries(sources[story]), name = `word/${story}s.xml`;
  if (kind === "element") entries.set(name, encode(decode(entries.get(name)).replaceAll("‑", "</w:t><w:noBreakHyphen/><w:t>")));
  const files = new Map([["/input.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.filter(g => g.unicode === "-").length, 2);
  assert.ok(!glyphs.some(g => g.unicode === "‑"));
});

for (const split of [false, true])
it(`keeps the nonbreaking note word together across ${split ? "split" : "joined"} runs`, () => {
  const lines = new DocxStoryLines(80, 792);
  lines.roundFootnotePortions = true;
  const style = {fontFamily: "Courier" as const, size: 12};
  for (const [index, text] of (split ? ["Keep Alpha", "‑", "Beta"] : ["Keep Alpha‑Beta"]).entries())
    lines.add(text, {...style, color: index === 1 ? "3466A3" : "000000"});
  lines.endLine();
  assert.deepEqual(lines.lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("").trim()), ["Keep", "Alpha-Beta"]);
});

it("fits note text using the painted hyphen advance", () => {
  const lines = new DocxStoryLines(90.75, 792);
  lines.roundFootnotePortions = true;
  lines.add("Keep Alpha‑Beta", {fontFamily: "Arial", size: 12});
  lines.endLine();
  assert.equal(lines.lines.length, 1);
});

for (const story of ["footnote", "endnote"] as const)
it(`keeps ${story} PDF nonbreaking words together in a narrow column`, async () => {
  const entries = readZipArchiveEntries(sources[story]);
  entries.set("word/document.xml", encode(decode(entries.get("word/document.xml")).replace('w:right="1080"', 'w:right="9560"')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const hyphens = glyphs.filter(g => g.unicode === "-");
  assert.equal(hyphens.length, 2);
  for (const hyphen of hyphens)
    assert.equal(glyphs.filter(g => g.baselineY === hyphen.baselineY).map(g => g.unicode).join("").trim(), "Alpha-Beta");
  assert.deepEqual(files.get("/input.docx"), input);
});
