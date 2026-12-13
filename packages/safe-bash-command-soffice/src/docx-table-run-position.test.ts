import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-position/metrics.json" with {type: "json"};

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

const controls = new Map<string, ReturnType<typeof convert>>();
function control(sample: typeof measurements[number], route: Route) {
  const name = sample.name.slice(0, sample.name.lastIndexOf(sample.name.includes("--") ? "--" : "-")) + "-0";
  const key = `${route}:${name}`;
  let result = controls.get(key);
  if (!result) {
    result = readFile(new URL(`./fixtures/docx-table-position/${name}.docx`, import.meta.url)).then(input => convert(new Uint8Array(input), route));
    controls.set(key, result);
  }
  return {name, result};
}

// Recorded LibreOffice WASM 24.8.8.0 (@matbee/libreoffice-converter 2.7.2,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1); never run an oracle in tests.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements.filter(value => route === "command" || route === "sync" || ["position-context-next-table-arial-12--6", "position-context-next-table-mono-24-6"].includes(value.name)))
it(`DOCX table position matches recorded ${sample.name} metrics (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-position/${sample.name}.docx`, import.meta.url)));
  const glyphs = await convert(input, route), text = glyphs.map(g => g.unicode).join("");
  assert.equal(text, "Before X AfterSecond body paragraph.");
  const before = glyphs[0]!, script = glyphs[text.indexOf("X")]!, after = glyphs[text.indexOf("A")]!, next = glyphs[text.indexOf("S")]!;
  close(script.fontSize, sample.size, "painted font size");
  assert.equal(script.fontName, sample.font);
  close(script.baselineY - before.baselineY, sample.rise, "relative baseline");
  const zero = control(sample, route), reference = measurements.find(value => value.name === zero.name)!;
  const unshifted = await zero.result;
  // Compare with the zero-position control to isolate existing table placement
  // and paragraph-font leading differences from the added position extents.
  close(unshifted[0]!.baselineY - before.baselineY, sample.bodyY - reference.bodyY, "cell baseline growth");
  close(unshifted.find(g => g.unicode === "S")!.baselineY - next.baselineY, sample.nextY - reference.nextY, "following paragraph growth");
  if (route !== "sync") {
    close(792 - before.baselineY, sample.bodyY, "full-size cell baseline");
    close(792 - next.baselineY, sample.nextY, "following paragraph baseline");
  }
  close(after.baselineY, before.baselineY, "following run baseline");
  close(after.matrix[4]! - script.matrix[4]!, sample.advance, "script and space advance", 0.15);
  for (const glyph of glyphs) if (glyph !== script) assert.equal(glyph.fontSize, 12);
});


const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function table(position?: number, continuation = "paragraph") {
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = (content: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240"/></w:pPr>${content}</w:p>`;
  const offset = position === undefined ? "" : `<w:position w:val="${position}"/>`;
  const content = run("A") + run("B", offset) + run("C", offset + '<w:b/><w:i/>')
    + run("D", position === undefined ? "" : '<w:position w:val="0"/>') + run("E")
    + run("F", '<w:vertAlign w:val="superscript"/>') + run("G", '<w:vertAlign w:val="subscript"/>');
  const first = paragraph(content);
  const following = paragraph(run("Next"));
  const cells = continuation === "row" ? `<w:tr><w:tc>${first}</w:tc></w:tr><w:tr><w:tc>${following}</w:tc></w:tr>`
    : `<w:tr><w:tc>${first}${following}</w:tc></w:tr>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${w}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>${cells}</w:tbl>${paragraph(run("After"))}</w:body></w:document>`)});
}
for (const route of ["command", "sync"] as const) {
  for (const continuation of ["paragraph", "row"]) for (const position of [-6, 6])
  it(`keeps full-size split offsets, scripts and following ${continuation} (${route}, ${position})`, async () => {
    const glyphs = await convert(table(position, continuation), route), zero = await convert(table(0, continuation), route);
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGNextAfter");
    const baseline = glyphs[0]!.baselineY;
    for (const glyph of glyphs.slice(0, 7)) {
      close(glyph.fontSize, "FG".includes(glyph.unicode) ? 7 : 12, `${glyph.unicode} font size`);
      close(glyph.baselineY - baseline, "BC".includes(glyph.unicode) ? Math.sign(position) * 3.45
        : glyph.unicode === "F" ? 4.75 : glyph.unicode === "G" ? -1 : 0, `${glyph.unicode} baseline`);
    }
    assert.equal(glyphs[2]!.fontName, "LiberationSans-BoldItalic");
    for (const word of ["N", "A"]) {
      const actual = word === "A" ? glyphs.at(-5)! : glyphs.find(g => g.unicode === word)!;
      const before = word === "A" ? zero.at(-5)! : zero.find(g => g.unicode === word)!;
      close(before.baselineY - actual.baselineY, 3.45, `following ${word} moves by the occupied offset`);
    }
  });
  it(`explicit zero matches omitted table position (${route})`, async () => {
    assert.deepEqual(await convert(table(0), route), await convert(table(), route));
  });
}
