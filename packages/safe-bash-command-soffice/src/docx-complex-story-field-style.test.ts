import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const plain = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/><w:b w:val="0"/><w:i w:val="0"/><w:color w:val="auto"/>';
const styled = '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="36"/><w:b/><w:i/><w:color w:val="FF0000"/>';
const named = '<w:rStyle w:val="Child"/>';
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
const samples = [
  {name: "cached result only", result: styled, end: "", size: 11, font: "LiberationSans", red: false},
  {name: "direct closing style", result: plain, end: styled, size: 18, font: "LiberationMono-BoldItalic", red: true},
  {name: "inherited closing style", result: plain, end: named, size: 18, font: "LiberationMono-BoldItalic", red: true},
  {name: "explicit closing resets", result: styled, end: named + plain, size: 11, font: "LiberationSans", red: false},
  {name: "paragraph inheritance", result: plain, end: "", paragraph: "Styled", size: 18, font: "LiberationMono-BoldItalic", red: true},
  {name: "document defaults", result: plain, end: "", defaults: styled, size: 18, font: "LiberationMono-BoldItalic", red: true},
  {name: "mixed run sizes", result: '<w:sz w:val="48"/>', end: '<w:sz w:val="28"/>', size: 14, font: "LiberationSans", red: false},
  {name: "uniform control", result: plain, end: plain, size: 11, font: "LiberationSans", red: false},
  {name: "uncached field", result: plain, end: named, cached: false, size: 18, font: "LiberationMono-BoldItalic", red: true}
];
type Sample = typeof samples[number];
function source(sample: Sample) {
  const field = (instruction: string) => run('<w:fldChar w:fldCharType="begin"/>', '<w:sz w:val="16"/>')
    + run(`<w:instrText>${instruction.slice(0, 2)}</w:instrText>`, '<w:sz w:val="24"/>')
    + run(`<w:instrText>${instruction.slice(2)}</w:instrText>`)
    + run('<w:fldChar w:fldCharType="separate"/>', '<w:sz w:val="36"/>')
    + (sample.cached === false ? "" : run('<w:t>99</w:t>', sample.result))
    + run('<w:fldChar w:fldCharType="end"/>', sample.end);
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run('<w:t>First</w:t>', plain)}</w:p><w:p><w:r><w:br w:type="page"/></w:r>${run('<w:t>Second</w:t>', plain)}</w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/><w:pgNumType w:fmt="upperRoman"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${sample.defaults ?? plain}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="24"/></w:rPr></w:style><w:style w:type="character" w:styleId="Parent"><w:name w:val="Parent"/><w:rPr>${styled}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Parent"/></w:style><w:style w:type="paragraph" w:styleId="Styled"><w:name w:val="Styled"/><w:rPr>${styled}</w:rPr></w:style></w:styles>`),
    ...Object.fromEntries(["header", "footer"].map(kind => [`word/${kind}.xml`, encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${sample.paragraph ? `<w:pPr><w:pStyle w:val="${sample.paragraph}"/></w:pPr>` : ""}${run('<w:t>[</w:t>', plain)}${field("PAGE \\* ROMAN")}${run('<w:t>/</w:t>', plain)}${field("NUMPAGES")}${run('<w:t>]</w:t>', plain)}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)]))
  });
}
async function convert(input: Uint8Array, route: "async" | "sync" | "file" | "command", format = "pdf") {
  const saved = input.slice(), files = new Map([["/source.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", format, "/source.docx"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "sync" ? runSofficeCliSync(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(files.get("/source.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), route === "async" || route === "sync" ? ["source.docx"] : ["source.docx", `source.${format}`]);
    return route === "async" || route === "sync" ? files.get(`/source.${format}`)! : await readFuseFile(fs, `/source.${format}`);
  } finally {await fs.destroy();}
}
function inspectPdf(bytes: Uint8Array, sample: Sample) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) for (const kind of ["header", "footer"]) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs.filter(g => kind === "header" ? g.baselineY > 720 : g.baselineY < 70);
    assert.equal(glyphs.map(g => g.unicode).join(""), `[${page ? "II" : "I"}/2]`);
    for (const glyph of glyphs) {
      const field = glyph.unicode === "I" || glyph.unicode === "2";
      assert.equal(glyph.fontSize, field ? sample.size : 11);
      assert.equal(glyph.fontName, field ? sample.font : "LiberationSans");
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], field && sample.red ? [1, 0, 0] : [0, 0, 0]);
    }
  }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: closing runs select
// character formatting; edits to cached-result formatting leave it unchanged.
for (const sample of samples) it(`uses ${sample.name} for complex header/footer PAGE and NUMPAGES`, async () => {
  inspectPdf(await convert(source(sample), "command"), sample);
});
for (const route of ["async", "file", "sync"] as const) it(`resolves closing-run formatting (${route})`, async () => {
  const sample = samples[route === "sync" ? 1 : 2]!;
  inspectPdf(await convert(source(sample), route), sample);
});

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
it("retains the closing-run size on live ODT story fields", async () => {
  const output = await convert(source(samples[2]!), "command", "odt");
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml"))))];
  const fields = nodes.filter(node => node.localName === "page-number" || node.localName === "page-count");
  assert.equal(fields.length, 4);
  for (const field of fields) {
    const parent = nodes.find(node => node.children.includes(field))!;
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(parent, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-size"), "18pt");
    assert.equal(attr(field, "fixed"), undefined);
    assert.equal(attr(field, "num-format"), field.localName === "page-number" ? "I" : undefined);
  }
});
it("retains closing-run formatting and live RTF story instructions", async () => {
  const output = decode(await convert(source(samples[2]!), "command", "rtf"));
  assert.equal(output.split('{\\field{\\*\\fldinst PAGE \\\\* ROMAN}').length - 1, 2);
  assert.equal(output.split('{\\field{\\*\\fldinst NUMPAGES}').length - 1, 2);
  assert.ok(!output.includes("99"));
  const bytes = encode(output), parser = rtfTextSteps(bytes.length, true);
  const groups = new Map<number, number>(), colors = new Map<number, number>();
  let step = parser.next(), fields = 0;
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text" && (event.pageField || event.value === "I")) {
      fields++;
      assert.equal(event.size, 18);
      assert.equal(event.bold, true);
      assert.equal(event.italic, true);
      assert.equal(event.color, 0xff0000);
      assert.ok(output.includes(`{\\f${event.font}\\fnil Courier New;}`));
    }
    step = parser.next(value);
  }
  assert.equal(fields, 4);
});
