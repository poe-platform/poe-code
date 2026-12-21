import assert from "node:assert/strict";
import { it } from "node:test";
import { DocxStoryLines } from "./docx-stories.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

// Recorded LibreOfficeDev 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No reference runtime in tests.
function fixture(kind: "footnote" | "endnote", underline: string, tabs = 1, isolated = false) {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  // Explicit 126/252pt stops isolate paint from default-tab spacing.
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const tab = isolated
    ? `</w:r><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="48"/><w:color w:val="0000FF"/>${underline}</w:rPr><w:tab/></w:r><w:r><w:rPr>${font}<w:color w:val="0000FF"/></w:rPr>`
    : '<w:tab/>'.repeat(tabs);
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "[Content_Types].xml": `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[["document", "document.main"], ["styles", "styles"], [kind + "s", kind + "s"]].map(([name, type]) => `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join("")}</Types>`,
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="2520"/><w:tab w:val="left" w:pos="5040"/></w:tabs></w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:t>Before</w:t></w:r><w:r><w:rPr>${font}<w:color w:val="0000FF"/>${isolated ? "" : underline}</w:rPr><w:t>MARKER</w:t>${tab}<w:t>AFTER</w:t></w:r><w:r><w:t>End</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Underlined"><w:name w:val="Underlined"/><w:rPr><w:u w:val="single"/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}

async function convert(input: Uint8Array, mode: "command" | "sync" | "async" | "file") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual((mode === "sync" || mode === "async") ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load((mode === "sync" || mode === "async") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    if (mode === "command" || mode === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

const glyphLayout = (value: Awaited<ReturnType<typeof convert>>) => value.glyphs.map(({unicode, matrix, advanceWidth, fontSize, color}) => ({unicode, matrix: matrix.map(value => Math.round(value * 1000) / 1000), advanceWidth: Math.round(advanceWidth * 1000) / 1000, fontSize, color}));

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const [name, properties, painted, tabs] of [
  ["single", '<w:u w:val="single"/>', true, 1],
  ["inherited single", '<w:rStyle w:val="Underlined"/>', true, 1],
  ["consecutive", '<w:u w:val="single"/>', true, 2],
  ["plain", "", false, 1],
  ["explicit none", '<w:rStyle w:val="Underlined"/><w:u w:val="none"/>', false, 1]
] as const) it(`${kind} ${name} tab keeps underline portions and positions (${mode})`, async () => {
  const page = await convert(fixture(kind, properties, tabs), mode);
  const control = await convert(fixture(kind, "", tabs), mode);
  assert.deepEqual(glyphLayout(page), glyphLayout(control), "glyph origins, advances, labels and colors do not change");
  const blue = page.glyphs.filter(glyph => glyph.color.b === 1);
  assert.ok(Math.abs(blue[6]!.matrix[4] - (tabs === 2 ? 324.1 : 198.1)) < 0.002, "authored stops keep AFTER fixed");
  assert.equal(blue.map(glyph => glyph.unicode).join(""), "MARKERAFTER");
  // Writer shifts LTR glyph paint by 0.1pt, leaving decorations at the layout origin.
  const start = blue[0]!.matrix[4] - 0.1, end = page.glyphs.at(-3)!.matrix[4] - 0.1;
  const tabStart = blue[5]!.matrix[4] + blue[5]!.advanceWidth, tabEnd = blue[6]!.matrix[4];
  assert.ok(tabEnd > tabStart + 1, "fixture has a visible tab advance");
  const strokes = page.paths.filter(path => path.strokeColor?.b === 1).map(path => {
    const [left, right] = path.segments;
    assert.ok(left?.kind === "move" && right?.kind === "line");
    assert.equal(left.y, right.y);
    // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, Arial 12pt.
    assert.ok(Math.abs(left.y - blue[0]!.baselineY + 1.3) < 0.002);
    assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.002);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    return [left.x, right.x];
  }).sort((a, b) => a[0]! - b[0]!);
  if (!painted) { assert.deepEqual(strokes, []); return; }
  assert.ok(strokes.length);
  // Recorded WASM uses separate device-rounded portions: MARKER ends at
  // 158.35/155.25pt, then the tab begins at 158.4/155.3pt. A 0.05pt
  // interstroke gap is real; missing a 39.6/42.7pt tab is not.
  for (let index = 0; index < tabs; index++) {
    const left = index ? 198 : kind === "footnote" ? 158.4 : 155.3;
    const right = index ? 324 : 198;
    assert.ok(strokes.some(([x1, x2]) => Math.abs(x1! - left) < 0.02 && Math.abs(x2! - right) < 0.002), "each authored tab owns a painted portion");
  }
  let covered = start;
  for (const [left, right] of strokes) {
    const tabPortion = Math.abs(left! - (kind === "footnote" ? 158.4 : 155.3)) < 0.02;
    assert.ok(Math.abs(left! - covered) < (tabPortion ? 0.051 : 0.002), `underline gap at ${covered}..${left}, tab ${tabStart}..${tabEnd}`);
    covered = right!;
  }
  assert.ok(Math.abs(covered - end) < 0.002, `underline ends at AFTER, before the plain adjacent run: ${covered} vs ${end}`);
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`${kind} isolated large underlined tab preserves surrounding line metrics (${mode})`, async () => {
  const page = await convert(fixture(kind, '<w:u w:val="single"/>', 1, true), mode);
  const control = await convert(fixture(kind, "", 1, true), mode);
  assert.deepEqual(glyphLayout(page), glyphLayout(control), "decoration-only tab does not change glyphs or note baselines");
  const blue = page.glyphs.filter(glyph => glyph.color.b === 1);
  const strokes = page.paths.filter(path => path.strokeColor?.b === 1);
  assert.equal(strokes.length, 1);
  const [start, end] = strokes[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  // Recorded actual WASM: the isolated 24pt tab owns its metrics while
  // adjacent 12pt text and the note baseline stay put.
  assert.ok(Math.abs(start.x - (kind === "footnote" ? 158.4 : 155.3)) < 0.02);
  assert.ok(Math.abs(end.x - 198) < 0.002);
  assert.ok(Math.abs(blue[6]!.matrix[4] - 198.1) < 0.002);
  assert.ok(Math.abs(start.y - blue[0]!.baselineY + 2.6) < 0.002);
  assert.ok(Math.abs(strokes[0]!.strokeWidth - 1.3) < 0.002);
  assert.deepEqual(strokes[0]!.strokeColor, {r: 0, g: 0, b: 1});
  assert.equal(control.paths.filter(path => path.strokeColor?.b === 1).length, 0);
});

it("keeps tab decoration runs bounded at the note line edge", () => {
  const lines = new DocxStoryLines(72, 100);
  lines.add("\t".repeat(1000), {underline: true, underlineTab: true});
  lines.endLine();
  assert.equal(lines.lines[0]!.runs.length, 2);
  assert.deepEqual(lines.lines[0]!.runs.map(run => "tabWidth" in run ? run.tabWidth : undefined), [36, 36]);
});

for (const mode of ["async", "file"] as const)
it(`authored note-tab paint reaches the ${mode} wrapper`, async () => {
  const input = fixture("footnote", '<w:u w:val="single"/>', 1, true);
  const page = await convert(input, mode);
  const expected = await convert(input, "command");
  assert.deepEqual(glyphLayout(page), glyphLayout(expected));
  assert.deepEqual(page.paths, expected.paths);
  assert.equal(page.paths.filter(path => path.strokeColor?.b === 1).length, 1);
});

for (const mode of ["command", "sync"] as const)
it(`an isolated tab keeps its own underline color (${mode})`, async () => {
  const page = await convert(fixture("footnote", '<w:u w:val="single" w:color="FF0000"/>', 1, true), mode);
  const control = await convert(fixture("footnote", '<w:u w:val="none"/>', 1, true), mode);
  assert.deepEqual(glyphLayout(page), glyphLayout(control));
  const strokes = page.paths.filter(path => path.strokeColor?.r === 1);
  assert.equal(strokes.length, 1);
  assert.deepEqual(strokes[0]!.strokeColor, {r: 1, g: 0, b: 0});
  assert.equal(page.paths.filter(path => path.strokeColor?.b === 1).length, 0);
  assert.equal(control.paths.filter(path => path.strokeColor?.r === 1 || path.strokeColor?.b === 1).length, 0);
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["output limit", "cancel publication"] as const)
it(`${kind} tab paint preserves atomic file output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, '<w:u w:val="single"/>', 1, true);
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const stopped = new Error("cancel note output");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384, "bounded output chunks");
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    await assert.rejects(runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 1000} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`an isolated word-only tab stays unpainted (${kind}, ${mode})`, async () => {
  const page = await convert(fixture(kind, '<w:u w:val="words"/>', 1, true), mode);
  const control = await convert(fixture(kind, '<w:u w:val="none"/>', 1, true), mode);
  assert.deepEqual(glyphLayout(page), glyphLayout(control));
  assert.equal(page.paths.filter(path => path.strokeColor?.b === 1).length, 0);
});
