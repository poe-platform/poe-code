import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-position/metrics.json" with {type: "json"};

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
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1); never run an oracle in tests.
// Command and sync cover both renderers; file and async retain all five offsets at 12pt.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.font === "LiberationSans" && sample.size === 12))
it(`DOCX position matches recorded ${sample.name} metrics (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-position/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route), text = glyphs.map(g => g.unicode).join("");
  assert.equal(text, "Before X AfterSecond body paragraph.");
  const before = glyphs[0]!, script = glyphs[text.indexOf("X")]!, after = glyphs[text.indexOf("A")]!, next = glyphs[text.indexOf("S")]!;
  close(script.fontSize, sample.size, "painted font size");
  assert.equal(script.fontName.replaceAll("-", ""), sample.font.replaceAll("-", ""));
  close(script.baselineY - before.baselineY, sample.rise, "relative baseline");
  close(792 - before.baselineY, sample.bodyY, "full-size body baseline");
  close(792 - next.baselineY, sample.nextY, "following paragraph baseline");
  close(after.baselineY, before.baselineY, "following run baseline");
  close(after.matrix[4]! - script.matrix[4]!, sample.advance, "script and space advance", 0.15);
  for (const glyph of glyphs) if (glyph !== script) assert.equal(glyph.fontSize, 12);
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function splitRuns(position: number | undefined, bidi = false) {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const offset = position === undefined ? "" : `<w:position w:val="${position}"/>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr>${bidi ? '<w:bidi/>' : ''}</w:pPr>${run("A")}${run("B", offset)}${run("C", offset + '<w:b/><w:i/><w:color w:val="FF0000"/>')}${run("D", position === undefined ? "" : '<w:position w:val="0"/>')}${run("E")}${run("F", '<w:vertAlign w:val="superscript"/>')}${run("G", '<w:vertAlign w:val="subscript"/>')}</w:p><w:p>${run("Next")}</w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "file", "async", "sync"] as const) for (const bidi of [false, true]) {
  for (const position of [-6, 6]) it(`keeps adjacent formatting, resets and automatic scripts (${route}, ${position}, bidi=${bidi})`, async () => {
    const glyphs = await convert(splitRuns(position, bidi), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGNext");
    const baseline = glyphs[0]!.baselineY;
    for (const glyph of glyphs.slice(0, 7)) {
      const scripted = "FG".includes(glyph.unicode);
      close(glyph.fontSize, scripted ? 7 : 12, `${glyph.unicode} font size`);
      close(glyph.baselineY - baseline, "BC".includes(glyph.unicode) ? Math.sign(position) * 3.45
        : glyph.unicode === "F" ? 4.75 : glyph.unicode === "G" ? -1 : 0, `${glyph.unicode} baseline`);
    }
    assert.equal(glyphs[2]!.fontName, "LiberationSans-BoldItalic");
    assert.deepEqual(glyphs[2]!.color, {r: 1, g: 0, b: 0});
  });
  it(`explicit zero matches omitted position (${route}, bidi=${bidi})`, async () => {
    const omitted = await convert(splitRuns(undefined, bidi), route);
    const zero = await convert(splitRuns(0, bidi), route);
    const geometry = (glyphs: typeof zero) => glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.matrix, g.baselineY]);
    assert.deepEqual(geometry(zero), geometry(omitted));
  });
}
