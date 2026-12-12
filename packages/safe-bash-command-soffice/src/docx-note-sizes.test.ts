import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const style = (id: string, size?: number, base = "", type = "paragraph") => `<w:style w:type="${type}" w:styleId="${id}"${id === "Normal" ? ' w:default="1"' : ""}>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${size === undefined ? "" : `<w:sz w:val="${size * 2}"/>`}</w:rPr></w:style>`;
function fixture(kind: "footnote" | "endnote", body: string, styles = style("Normal", 12), paragraph = "", width = 12240, filler = 0) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${`<w:p>${run("Filler")}</w:p>`.repeat(filler)}<w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph ? `<w:pStyle w:val="${paragraph}"/>` : ""}</w:pPr><w:r><w:${kind}Ref/></w:r>${body}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}">${styles}</w:styles>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
async function convert(input: Uint8Array, mode: "command" | "sync") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  return PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
}
for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const) {
  for (const [name, definitions, paragraph, properties, surrounding, target] of [
    ["plain inherited 12pt", style("Normal", 12), "", "", 12, 12],
    ["direct 24pt and reset", style("Normal", 12), "", '<w:sz w:val="48"/>', 12, 24],
    ["document defaults", '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="26"/></w:rPr></w:rPrDefault></w:docDefaults>', "", "", 13, 13],
    ["paragraph basedOn", style("Normal", 12) + style("Base", 20) + style("Note", undefined, "Base"), "Note", "", 20, 20],
    ["character basedOn", style("Normal", 12) + style("Base", 24, "", "character") + style("Large", undefined, "Base", "character"), "", '<w:rStyle w:val="Large"/>', 12, 24],
    ["direct reset over style", style("Normal", 12) + style("Large", 24, "", "character"), "", '<w:rStyle w:val="Large"/><w:sz w:val="17"/>', 12, 8.5]
  ] as const) it(`${kind} preserves ${name} and separate label size (${mode})`, async () => {
    const pdf = await convert(fixture(kind, run("Before") + run("Target", properties) + run("After"), definitions, paragraph), mode);
    const pageGlyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
    const first = pageGlyphs.map(glyph => glyph.unicode).join("").indexOf("Before");
    assert.ok(first >= 0);
    const glyphs = pageGlyphs.filter(glyph => glyph.baselineY <= pageGlyphs[first]!.baselineY);
    const labelLength = glyphs.map(glyph => glyph.unicode).join("").indexOf("Before");
    assert.ok(labelLength > 0);
    assert.ok(glyphs.slice(0, labelLength).every(glyph => glyph.fontSize === surrounding));
    assert.deepEqual(glyphs.slice(labelLength).map(glyph => [glyph.unicode, glyph.fontSize]),
      [["Before", surrounding], ["Target", target], ["After", surrounding]].flatMap(([text, size]) => Array.from(text as string, char => [char, size])));
    assert.equal(new Set(glyphs.map(glyph => glyph.baselineY)).size, 1);
    if (kind === "footnote") assert.ok(glyphs[0]!.baselineY > 72);
  });
  it(`${kind} wraps inherited sizes like explicit sizes with nonoverlapping lines (${mode})`, async () => {
    const geometry = [];
    for (const inherited of [true, false]) {
      const properties = inherited ? '<w:rStyle w:val="Large"/>' : '<w:sz w:val="48"/>';
      const pdf = await convert(fixture(kind, run("WW WW WW WW WW WW", properties) + run(" tail tail tail"), style("Normal", 12) + style("Large", 24, "", "character"), "", 4600), mode);
      const pageGlyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
      const first = pageGlyphs.find(glyph => glyph.unicode === "W")!;
      const glyphs = pageGlyphs.filter(glyph => glyph.baselineY <= first.baselineY);
      const lines = new Map<number, typeof glyphs>();
      for (const glyph of glyphs) lines.set(glyph.baselineY, [...lines.get(glyph.baselineY) ?? [], glyph]);
      assert.ok(lines.size >= 3);
      const rows = [...lines.values()];
      for (let i = 1; i < rows.length; i++) assert.ok(Math.min(...rows[i - 1]!.map(g => g.bbox[1])) > Math.max(...rows[i]!.map(g => g.bbox[3])));
      assert.ok(glyphs.every(g => g.bbox[0] >= 71 && g.bbox[2] <= 159));
      if (kind === "footnote") assert.ok(Math.min(...lines.keys()) > 72);
      geometry.push(glyphs.map(glyph => [glyph.unicode, glyph.fontSize, glyph.baselineY, glyph.matrix]));
    }
    assert.deepEqual(geometry[0], geometry[1]);
  });
}

for (const mode of ["command", "sync"] as const) it(`moves a crowded reference with its measured 24pt footnote (${mode})`, async () => {
  const pdf = await convert(fixture("footnote", run("Large note ".repeat(30), '<w:sz w:val="48"/>'), style("Normal", 12), "", 12240, 32), mode);
  assert.ok(pdf.pageCount > 1);
  const last = pdf.getPage(pdf.pageCount - 1), glyphs = last.evaluateDisplayList().glyphs;
  const first = glyphs.find(glyph => glyph.fontSize === 24)!;
  const body = glyphs.filter(glyph => glyph.baselineY > first.baselineY), note = glyphs.filter(glyph => glyph.baselineY <= first.baselineY);
  assert.ok(body.map(g => g.unicode).join("").startsWith("Body"));
  assert.ok(note.some(g => g.fontSize === 24));
  assert.ok(Math.abs(Math.min(...note.map(g => g.baselineY)) - 77.05) <= 0.1);
  assert.ok(Math.min(...body.map(g => g.bbox[1])) > Math.max(...note.map(g => g.bbox[3])));
});

for (const failure of ["invalid size", "oversized note", "output limit", "cancellation"] as const)
it(`preserves source and existing output on note size ${failure}`, async () => {
  const input = fixture("footnote", run(failure === "oversized note" ? "Large ".repeat(2000) : "Note", `<w:sz w:val="${failure === "invalid size" ? 0 : 48}"/>`));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancellation") controller.abort();
  let stderr = "";
  const result = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  if (failure === "output limit" || failure === "cancellation") await assert.rejects(async () => result,
    failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  else {
    assert.equal((await result).exitCode, 1);
    assert.ok(stderr.includes(failure === "invalid size" ? "Invalid DOCX run size" : "note does not fit"), stderr);
  }
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} preserves authored label spacing and glyph advances (${mode})`, async () => {
  const advances: number[] = [];
  // Recorded LibreOffice WASM 24.8.8 note-line advances for the six spacing controls.
  const reference = kind === "footnote" ? [6.65, 9.974, 13.298] : [2.65, 5.974, 9.298];
  for (const spaces of [0, 1, 2]) {
    const pdf = await convert(fixture(kind, run(" ".repeat(spaces) + "NOTE")), mode);
    const page = pdf.getPage(pdf.pageCount - 1), glyphs = page.evaluateDisplayList().glyphs;
    const body = glyphs.find(glyph => glyph.unicode === "N")!;
    const line = glyphs.filter(glyph => glyph.baselineY === body.baselineY);
    assert.equal(line.map(glyph => glyph.unicode).join(""), (kind === "footnote" ? "1" : "i") + " ".repeat(spaces) + "NOTE");
    advances.push(body.matrix[4]! - line[0]!.matrix[4]!);
    assert.ok(Math.abs(advances[spaces]! - reference[spaces]!) < 0.05);
    assert.ok(pdf.getPage(0).extractText().includes("Body"));
  }
  assert.ok(Math.abs(advances[1]! - advances[0]! - 3.336) < 0.02);
  assert.ok(Math.abs(advances[2]! - advances[1]! - 3.336) < 0.02);
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} trims default XML whitespace before retaining note spacing (${mode})`, async () => {
  const pdf = await convert(fixture(kind, '<w:r><w:t xml:space="default">  NOTE  </w:t></w:r>'), mode);
  const glyphs = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  const body = glyphs.find(glyph => glyph.unicode === "N")!;
  assert.equal(glyphs.filter(glyph => glyph.baselineY === body.baselineY).map(glyph => glyph.unicode).join(""), (kind === "footnote" ? "1" : "i") + "NOTE");
});

for (const mode of ["command", "sync"] as const)
it(`wraps preserved endnote spaces without an explicit font or size (${mode})`, async () => {
  const pdf = await convert(fixture("endnote", run("Note text ".repeat(40) + "END"), "", "", 3600), mode);
  assert.ok(pdf.pageCount > 1);
  assert.ok(pdf.getPage(pdf.pageCount - 1).extractText().includes("END"));
  for (let i = 0; i < pdf.pageCount; i++)
    assert.ok(pdf.getPage(i).evaluateDisplayList().glyphs.every(glyph => glyph.bbox[2] < 110));
});
