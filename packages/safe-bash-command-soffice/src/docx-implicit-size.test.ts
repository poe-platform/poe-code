import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const defaults = (properties = "") => `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults>`;
const normal = (properties = "") => `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr>${properties}</w:rPr></w:style>`;
const size = (points: number | undefined) => points === undefined ? "" : `<w:sz w:val="${points * 2}"/>`;
const run = (text = "Sample text", properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const paragraph = (runs: string, properties = "") => `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto" w:before="0" w:after="0"/>${properties}</w:pPr>${runs}</w:p>`;
function source(styles: string | undefined, body: string) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:bottom="1080" w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`),
    ...(styles === undefined ? {} : {"word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)})
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "file") {
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"], original = input.slice();
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
// Recorded Western Latin controls from LibreOffice WASM 2.7.2, Arial, 54pt margins.
const baseline = new Map([[10, 63.4], [11, 64.3], [12, 65.25], [14, 67.15], [18, 70.9]]);
const cases: {name: string; styles: string | undefined; direct?: number | undefined; expected: number; color?: string}[] = [];
for (const [name, styles] of Object.entries({missing: undefined, empty: "", defaults: defaults(), normal: normal()})) {
  for (const direct of [undefined, 11, 12, 18]) cases.push({name: `${name}/${direct ?? "omitted"}`, styles, direct, expected: direct ?? (name === "defaults" ? 10 : 11)});
}
cases.push(
  {name: "no rPrDefault", styles: "<w:docDefaults><w:pPrDefault><w:pPr/></w:pPrDefault></w:docDefaults>", expected: 11},
  {name: "empty rPrDefault", styles: "<w:docDefaults><w:rPrDefault/></w:docDefaults>", expected: 10},
  {name: "color only", styles: defaults('<w:color w:val="3466A3"/>'), expected: 10, color: "3466A3"},
  {name: "default 10", styles: defaults(size(10)), expected: 10},
  {name: "default 14", styles: defaults(size(14)), expected: 14},
  {name: "Normal 14", styles: defaults() + normal(size(14)), expected: 14},
  {name: "direct 10", styles: defaults(), direct: 10, expected: 10},
  {name: "empty rPrDefault/direct 10", styles: "<w:docDefaults><w:rPrDefault/></w:docDefaults>", direct: 10, expected: 10},
  {name: "color only/direct 10", styles: defaults('<w:color w:val="3466A3"/>'), direct: 10, expected: 10, color: "3466A3"}
);
for (const route of ["command", "sync"] as const) {
  for (const entry of cases) it(`resolves DOCX default size for ${entry.name} (${route})`, async () => {
    const pdf = await convert(source(entry.styles, paragraph(run("Sample text", size(entry.direct)))), route);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Sample text");
    assert.ok(glyphs.every(glyph => glyph.fontName?.endsWith("LiberationSans")));
    assert.deepEqual([...new Set(glyphs.map(glyph => glyph.fontSize))], [entry.expected]);
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - 54.1) < 0.001);
    assert.ok(Math.abs(792 - glyphs[0]!.baselineY - baseline.get(entry.expected)!) < 0.001);
    if (entry.color) {
      assert.ok(glyphs.every(glyph => [glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)).join() === "52,102,163"));
      const explicit = await convert(source(entry.styles, paragraph(run("Sample text", size(10)))), route);
      assert.deepEqual(glyphs, explicit.getPage(0).evaluateDisplayList().glyphs);
    }
  });
  it(`preserves style/run precedence and line metrics with implicit size (${route})`, async () => {
    const styles = defaults() + normal() + '<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="28"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Base"/></w:style><w:style w:type="character" w:styleId="Large"><w:name w:val="Large"/><w:rPr><w:sz w:val="36"/></w:rPr></w:style>';
    const body = paragraph(run("A")) + paragraph(run("B") + run("C", '<w:rStyle w:val="Large"/>') + run("D", '<w:rStyle w:val="Large"/>' + size(12)), '<w:pStyle w:val="Derived"/>') + paragraph(run("E"));
    const actual = (await convert(source(styles, body), route)).getPage(0).evaluateDisplayList().glyphs;
    const explicit = (await convert(source(styles.replace(defaults(), defaults(size(10))), body), route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(actual.map(glyph => glyph.unicode).join(""), "ABCDE");
    assert.deepEqual(actual.map(glyph => glyph.fontSize), [10, 14, 18, 12, 10]);
    assert.deepEqual(actual, explicit);
  });
}
it("applies the default size through the retained file API", async () => {
  const pdf = await convert(source("<w:docDefaults><w:rPrDefault/></w:docDefaults>", paragraph(run())), "file");
  assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(glyph => glyph.fontSize === 10));
});
