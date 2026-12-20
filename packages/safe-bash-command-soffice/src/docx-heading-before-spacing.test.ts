import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
function document(id: string, name: string, before?: number, styleBefore?: number, parent = "", defaults = "") {
  const paragraph = (text: string, style: string, before: number | undefined, bold: boolean) => `<w:p><w:pPr><w:pStyle w:val="${style}"/><w:spacing ${before === undefined ? "" : `w:before="${before}"`} w:after="0"/></w:pPr><w:r><w:rPr>${font}<w:b w:val="${Number(bold)}"/><w:i w:val="0"/><w:color w:val="000000"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const styles = `<w:docDefaults><w:rPrDefault><w:rPr>${font}</w:rPr></w:rPrDefault>${defaults}</w:docDefaults><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:before="80"/></w:pPr></w:style>`
    + (id === "Normal" ? "" : `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:pPr><w:outlineLvl w:val="0"/>${styleBefore === undefined ? "" : `<w:spacing w:before="${styleBefore}"/>`}</w:pPr></w:style>`);
  return createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles ${ns}>${styles}</w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document ${ns}><w:body>${paragraph("First", "Normal", 0, false)}${paragraph("Target", id, before, true)}${paragraph("Last", "Normal", 0, false)}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`)
  });
}

type Route = "command" | "sync" | "async" | "file";
async function convert(input: Uint8Array, route: Route) {
  const original = Uint8Array.from(input), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  const files = new Map([["/input.docx", input]]);
  if (route === "sync" || route === "async") {
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(files.get("/output/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded Writer WASM (libreoffice-converter 2.7.2): 83.25, 97.05 + before,
// 110.85 + before. Heading levels share the inherited 12pt base margin.
const cases: {label: string; id: string; name: string; before?: number; styleBefore?: number; parent?: string; defaults?: string; points: number}[] = [];
for (let level = 1; level <= 9; level++) for (const before of [undefined, 0]) cases.push({label: `Heading${level} ${before ?? "absent"}`, id: `Heading${level}`, name: `heading ${level}`, ...(before === undefined ? {} : {before}), points: before === undefined ? 12 : 0});
for (const id of ["Normal", "CustomHeading"]) for (const before of [undefined, 0]) cases.push({label: `${id} ${before ?? "absent"}`, id, name: id === "Normal" ? id : "Custom Heading", ...(before === undefined ? {} : {before}), points: 0});
cases.push(
  {label: "style six", id: "Heading1", name: "heading 1", styleBefore: 120, points: 6},
  {label: "inherited four", id: "Heading1", name: "heading 1", parent: "Base", points: 4},
  {label: "empty defaults", id: "Heading1", name: "heading 1", defaults: "<w:pPrDefault><w:pPr/></w:pPrDefault>", points: 0},
  {label: "zero defaults", id: "Heading1", name: "heading 1", defaults: '<w:pPrDefault><w:pPr><w:spacing w:before="0"/></w:pPr></w:pPrDefault>', points: 0},
  {label: "four defaults", id: "Heading1", name: "heading 1", defaults: '<w:pPrDefault><w:pPr><w:spacing w:before="80"/></w:pPr></w:pPrDefault>', points: 4},
  {label: "Normal parent", id: "Heading1", name: "heading 1", parent: "Normal", points: 0},
  {label: "built-in name with arbitrary ID", id: "Imported", name: "Heading 2", points: 12},
  {label: "heading ID with custom name", id: "Heading1", name: "Custom Heading", points: 0},
  {label: "heading name prefix", id: "HeadingCustom", name: "Heading 1 Extra", points: 0}
);
for (const route of ["command", "sync"] as const) for (const sample of cases) it(`resolves imported heading before spacing: ${sample.label} (${route})`, async () => {
  const input = document(sample.id, sample.name, sample.before, sample.styleBefore, sample.parent, sample.defaults);
  const pdf = await convert(input, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  assert.equal(glyphs.map(g => g.unicode).join(""), "FirstTargetLast");
  assert.ok(glyphs.every(g => g.fontSize === 12));
  assert.ok(glyphs.slice(5, 11).every(g => g.fontName?.includes("Bold")));
  if (route === "command") {
    const expected = [83.25, 97.05 + sample.points, 110.85 + sample.points];
    for (const [line, index] of [0, 5, 11].entries()) assert.ok(Math.abs(page.height - glyphs[index]!.baselineY - expected[line]!) < 0.002, `${sample.label}: line ${line} at ${page.height - glyphs[index]!.baselineY}, expected ${expected[line]}`);
  } else {
    // Compare explicit spacing to isolate import defaults from renderer geometry.
    const explicit = await convert(document(sample.id, sample.name, sample.points * 20, sample.styleBefore, sample.parent, sample.defaults), route);
    assert.deepEqual(glyphs.map(g => [g.unicode, g.baselineY, g.matrix[4], g.fontName, g.fontSize]), explicit.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.baselineY, g.matrix[4], g.fontName, g.fontSize]));
  }
});
for (const route of ["async", "file"] as const) for (const before of [undefined, 0]) it(`retains heading spacing through ${route} API (${before ?? "absent"})`, async () => {
  const pdf = await convert(document("Heading1", "heading 1", before), route), page = pdf.getPage(0);
  assert.ok(Math.abs(page.height - page.evaluateDisplayList().glyphs[5]!.baselineY - (before === undefined ? 109.05 : 97.05)) < 0.002);
});
