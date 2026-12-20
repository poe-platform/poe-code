import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

function fixture(family: string, size: number, kind: string, underline: boolean, label = "1") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const properties = `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/><w:kern w:val="0"/>`;
  const run = (text: string, on = false, script = "") => `<w:r><w:rPr>${properties}<w:u w:val="${on ? "single" : "none"}"/>${script}</w:rPr>${text}</w:r>`;
  const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
  const body = run(text("Before ")) + run(kind === "note" ? '<w:footnoteReference w:id="1"/>' : text(label), underline,
    '<w:color w:val="000000"/>' + (kind === "super" || kind === "sub" ? `<w:vertAlign w:val="${kind}script"/>` : "")) + run(text("after."));
  const parts: Record<string, string> = {
    "word/document.xml": `<w:document ${ns}><w:body><w:p>${body}</w:p><w:sectPr><w:pgMar w:left="1800"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  };
  if (kind === "note") {
    parts["word/_rels/document.xml.rels"] = '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>';
    parts["word/footnotes.xml"] = `<w:footnotes ${ns}><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>NOTE TEXT</w:t></w:r></w:p></w:footnote></w:footnotes>`;
  }
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}

async function convert(input: Uint8Array, route: string) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
      });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), buffered ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Matbee LibreOffice WASM 2.7.2 places each isolated underline at the
// glyph paint origin and truncates their layout span to the 720dpi device grid.
// Script layout sizes remain independent of the rounded painted font sizes.
const geometry = [
  ["Arial", 12, 3.8, 0.8, 0.4, 6.6, 1.3, 0.6],
  ["Arial", 18, 5.7, 1.2, 0.6, 10, 2, 1],
  ["Times New Roman", 12, 3.4, 0.8, 0.4, 6, 1.4, 0.7],
  ["Times New Roman", 18, 5.2, 1.2, 0.6, 9, 2, 1],
  ["Courier New", 12, 4.1, 1.1, 0.5, 7.2, 1.9, 0.8],
  ["Courier New", 18, 6.2, 1.6, 0.7, 10.8, 2.8, 1.3]
] as const;
for (const route of ["command", "sync"])
for (const [family, size, scriptWidth, scriptOffset, scriptThickness, normalWidth, normalOffset, normalThickness] of geometry)
for (const kind of ["note", "super", "sub", "normal"])
it(`aligns isolated ${family} ${size}pt ${kind} underline with its device width (${route})`, async () => {
  const actual = await convert(fixture(family, size, kind, true), route);
  const plain = await convert(fixture(family, size, kind, false), route);
  assert.deepEqual(actual.glyphs, plain.glyphs, "preserve every glyph, including the following portion and note body");
  const glyph = actual.glyphs[7]!;
  assert.equal(glyph.unicode, "1");
  assert.equal(actual.paths.length, plain.paths.length + 1);
  const path = actual.paths.find(path => !plain.paths.some(control => JSON.stringify(control) === JSON.stringify(path)))!;
  const [start, end] = path.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - glyph.matrix[4]) < 1e-6, `underline ${start.x}, text ${glyph.matrix[4]}`);
  assert.ok(Math.abs(end.x - start.x - (kind === "normal" ? normalWidth : scriptWidth)) < 0.0001, "match the WASM device width");
  assert.ok(Math.abs(glyph.baselineY - start.y - (kind === "normal" ? normalOffset : scriptOffset)) < 1e-6);
  assert.equal(start.y, end.y);
  assert.equal(path.strokeWidth, kind === "normal" ? normalThickness : scriptThickness);
  assert.deepEqual(path.strokeMatrix, [1, 0, 0, 1, start.x, glyph.baselineY]);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  assert.deepEqual(actual.paths.filter(candidate => candidate !== path), plain.paths, "preserve other paths");
});

for (const route of ["file", "async"]) it(`aligns an isolated script underline through ${route}`, async () => {
  const input = fixture("Arial", 12, "note", true);
  const actual = await convert(input, route), command = await convert(input, "command");
  assert.deepEqual(actual, command);
  const glyph = actual.glyphs[7]!;
  assert.ok(actual.paths.some(path => path.segments[0]?.kind === "move" && Math.abs(path.segments[0].x - glyph.matrix[4]) < 1e-6));
});

// Three Arial digits at the 6.95pt script layout size span 11.595776pt.
// Truncate once after accumulation; per-glyph truncation gives 11.4pt,
// while rounding to the ordinary 8640dpi layout grid gives 11.6pt.
for (const route of ["command", "sync"])
for (const kind of ["super", "sub"])
it(`truncates a complete isolated ${kind} span once (${route})`, async () => {
  const actual = await convert(fixture("Arial", 12, kind, true, "111"), route);
  const plain = await convert(fixture("Arial", 12, kind, false, "111"), route);
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.equal(actual.paths.length, 1);
  const [start, end] = actual.paths[0]!.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(end.x - start.x - 11.5) < 1e-6);
});
