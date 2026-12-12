import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 WASM (LibreOfficeDev 24.8.8.0.0),
// measured from the top of the 792pt page. No reference process runs in tests.
const cases = [
  ["note-wrap-metric-footnote-last-break-8", [675.75, 717.45], [90, 658.95, 234, 659.45]],
  ["note-wrap-metric-footnote-last-break-12", [675.75, 717.45], [90, 658.95, 234, 659.45]],
  ["note-wrap-metric-footnote-last-break-24", [673.25, 717.45], [90, 645.15, 234, 645.65]],
  ["note-wrap-metric-footnote-last-break-space", [675.75, 691.6, 717.45], [90, 658.95, 234, 659.45]],
  ["note-wrap-metric-endnote-last-break-8", [136.7, 178.4], [90, 119.9, 234, 120.4]],
  ["note-wrap-metric-endnote-last-break-12", [136.7, 178.4], [90, 119.9, 234, 120.4]],
  ["note-wrap-metric-endnote-last-break-24", [148, 192.2], [90, 119.9, 234, 120.4]],
  ["note-wrap-metric-endnote-last-break-space", [136.7, 178.4], [90, 119.9, 234, 120.4]],
  ["justify-gap-footnote-left-trailing-break", [675.75, 717.45], [90, 658.95, 234, 659.45]],
  ["justify-gap-endnote-left-trailing-break", [136.7, 178.4], [90, 119.9, 234, 120.4]]
] as const;
async function convert(input: Uint8Array, mode: "command" | "sync") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(mode === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
  const pdf = PdfDocument.load(mode === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const mode of ["command", "sync"] as const) for (const [name, expected, rectangle] of cases)
  it(`retains empty final note line metrics: ${name} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-empty-final-line/${name}.docx`, import.meta.url)));
    const display = await convert(input, mode);
    const rule = display.paths.find(path => path.fillColor && path.strokeColor)!;
    assert.ok(rule, "note separator");
    assert.deepEqual(rule.fillColor, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(rule.strokeWidth - 0.1) < 0.001);
    const rect = rule.segments.find(segment => segment.kind === "rect")!;
    assert.ok(rect && rect.kind === "rect");
    const actual = [rect.x, 792 - rect.y - rect.height, rect.x + rect.width, 792 - rect.y];
    actual.forEach((value, index) => assert.ok(Math.abs(value - rectangle[index]!) < 0.06,
      `separator ${index}: expected ${rectangle[index]}, got ${value}`));
    const glyphs = display.glyphs, text = glyphs.map(g => g.unicode).join("");
    const start = text.indexOf("First note");
    assert.ok(start > 0, text);
    const label = name.includes("footnote") ? "1" : "i";
    assert.equal(text, `Before ${label}after.Second body paragraph.${label}First note line.${name.includes("footnote") && name.endsWith("space") ? " " : ""}Second paragraph`);
    const baselines = [...new Set(glyphs.slice(start).map(g => 792 - g.baselineY))];
    assert.equal(baselines.length, expected.length);
    for (const [index, baseline] of baselines.entries())
      assert.ok(Math.abs(baseline - expected[index]!) <= 0.1, `line ${index}: expected ${expected[index]}, got ${baseline}`);
    assert.ok(Math.abs(792 - glyphs[0]!.baselineY - 83.25) <= 0.1);
    assert.ok(Math.abs(792 - glyphs[text.indexOf("Second")]!.baselineY - 109.1) <= 0.1);
  });

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const mode of ["command", "sync"] as const)
for (const [name, definitions, properties, mark] of [
  ["document defaults", '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="26"/><w:rFonts w:ascii="Courier New"/></w:rPr></w:rPrDefault></w:docDefaults>', "", '<w:sz w:val="26"/><w:rFonts w:ascii="Courier New"/>'],
  ["inherited paragraph style", '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="36"/><w:rFonts w:ascii="Times New Roman"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Note"><w:basedOn w:val="Base"/></w:style>', '<w:pStyle w:val="Note"/>', '<w:sz w:val="36"/><w:rFonts w:ascii="Times New Roman"/>'],
  ["direct paragraph mark", '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial"/></w:rPr></w:style>', '<w:rPr><w:sz w:val="40"/><w:rFonts w:ascii="Courier New"/></w:rPr>', '<w:sz w:val="40"/><w:rFonts w:ascii="Courier New"/>']
] as const) for (const breaks of [1, 2])
it(`uses ${name} for the final empty footnote line after ${breaks} breaks (${mode})`, async () => {
  for (const size of [8, 12, 24]) {
    const controls = [];
    for (const space of [false, true]) {
      const input = createStoredZipArchive(Object.fromEntries(Object.entries({
        "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:footnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
        "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
        "word/styles.xml": `<w:styles xmlns:w="${w}">${definitions}</w:styles>`,
        "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:pPr>${properties}</w:pPr><w:r><w:footnoteRef/></w:r><w:r><w:rPr><w:sz w:val="${size * 2}"/><w:rFonts w:ascii="Arial"/></w:rPr><w:t>Note</w:t>${"<w:br/>".repeat(breaks)}</w:r>${space ? `<w:r><w:rPr>${mark}</w:rPr><w:t xml:space="preserve"> </w:t></w:r>` : ""}</w:p></w:footnote></w:footnotes>`
      }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
      const display = await convert(input, mode);
      assert.equal(display.glyphs.map(g => g.unicode).join("").trimEnd(), "Body11Note");
      controls.push({glyphs: display.glyphs.filter(g => g.unicode !== " ").map(g => [g.unicode, g.fontSize, g.baselineY]), paths: display.paths});
    }
    assert.deepEqual(controls[0], controls[1], `${size}pt visible run must not set the final empty line font`);
  }
});
