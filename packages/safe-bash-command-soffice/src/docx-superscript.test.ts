import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-superscript/metrics.json" with {type: "json"};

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
for (const route of ["command", "async", "sync"] as const)
for (const sample of measurements.filter(value => route === "command" || route === "sync" || ["arial-12-baseline", "arial-12-superscript"].includes(value.name)))
it(`DOCX superscript matches recorded ${sample.name} metrics (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-superscript/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route), text = glyphs.map(g => g.unicode).join("");
  assert.equal(text, "Before X AfterSecond body paragraph.");
  const before = glyphs[0]!, script = glyphs[text.indexOf("X")]!, after = glyphs[text.indexOf("A")]!, next = glyphs[text.indexOf("S")]!;
  close(script.fontSize, sample.size, "painted font size");
  close(script.baselineY - before.baselineY, sample.rise, "relative baseline");
  close(792 - before.baselineY, sample.bodyY, "full-size body baseline");
  close(792 - next.baselineY, sample.nextY, "following paragraph baseline");
  close(after.baselineY, before.baselineY, "following run baseline");
  close(after.matrix[4]! - script.matrix[4]!, sample.advance, "script and space advance", 0.15);
  for (const glyph of glyphs) if (glyph !== script) assert.equal(glyph.fontSize, 12);
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
it("keeps default paragraph and heading script metrics in bidi text", async () => {
  for (const heading of [false, true]) for (const alignment of ["superscript", "subscript"]) {
    const results = [];
    for (const bidi of [false, true]) {
      const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
        `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr>${heading ? '<w:pStyle w:val="Heading1"/>' : ""}${bidi ? "<w:bidi/>" : ""}</w:pPr><w:r><w:t>A</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="${alignment}"/></w:rPr><w:t>B</w:t></w:r><w:r><w:t>C</w:t></w:r></w:p></w:body></w:document>`)});
      const glyphs = await convert(input, "sync"), baseline = glyphs[0]!.baselineY;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABC");
      assert.equal(glyphs[0]!.fontSize, heading ? 18 : 11);
      assert.ok(glyphs[1]!.fontSize < glyphs[0]!.fontSize);
      assert.ok(alignment === "superscript" ? glyphs[1]!.baselineY > baseline : glyphs[1]!.baselineY < baseline);
      results.push(glyphs.map(glyph => [glyph.fontSize, glyph.baselineY - baseline]));
    }
    assert.deepEqual(results[1], results[0], `${heading ? "heading" : "paragraph"} ${alignment}`);
  }
});

function styled(direction: boolean, inherited: "character" | "paragraph" | "default") {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${inherited === "character" ? '<w:rStyle w:val="RaisedChild"/>' : ""}${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const reset = '<w:vertAlign w:val="baseline"/>';
  const properties = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  const script = '<w:vertAlign w:val="superscript"/>';
  const parts = {
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr>${direction ? "<w:bidi/>" : ""}${inherited === "paragraph" ? '<w:pStyle w:val="RaisedChild"/>' : ""}</w:pPr>${run("A", reset)}${run("B")}${run("C", '<w:b/><w:color w:val="FF0000"/><w:u w:val="single"/>')}${run("D", reset)}${run("E")}</w:p></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr>${properties}${inherited === "default" ? script : ""}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="${inherited === "paragraph" ? "paragraph" : "character"}" w:styleId="Raised"><w:name w:val="Raised"/><w:rPr>${script}</w:rPr></w:style><w:style w:type="${inherited === "paragraph" ? "paragraph" : "character"}" w:styleId="RaisedChild"><w:name w:val="RaisedChild"/><w:basedOn w:val="Raised"/></w:style></w:styles>`
  };
  return createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([path, xml]) => [path, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const)
for (const inherited of ["character", "paragraph", "default"] as const) for (const bidi of [false, true])
it(`DOCX inherited ${inherited} superscript, resets and split styled runs (${route}, bidi=${bidi})`, async () => {
  const glyphs = await convert(styled(bidi, inherited), route);
  const baseline = glyphs.find(g => g.unicode === "D")!.baselineY;
  assert.equal(glyphs.length, 5);
  for (const glyph of glyphs) {
    const raised = "BCE".includes(glyph.unicode);
    close(glyph.fontSize, raised ? 7 : 12, `${glyph.unicode} size`);
    close(glyph.baselineY - baseline, raised ? 4.75 : 0, `${glyph.unicode} rise`);
  }
  const bold = glyphs.find(g => g.unicode === "C")!;
  assert.equal(bold.fontName, "LiberationSans-Bold");
  assert.deepEqual([bold.color.r, bold.color.g, bold.color.b], [1, 0, 0]);
});
