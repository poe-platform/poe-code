import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(family: string, mode: "off" | "on" | "absent" | "no defaults", text: string | string[]) {
  const kern = mode === "off" || mode === "on" ? `<w:kern w:val="${mode === "off" ? 0 : 2}"/>` : "";
  const defaults = mode === "no defaults" ? "" : '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>';
  const runs = (typeof text === "string" ? [text] : text).map(text => `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}" w:eastAsia="${family}" w:cs="${family}"/><w:spacing w:val="0"/><w:sz w:val="24"/><w:u w:val="none"/>${kern}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults}<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="24"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:jc w:val="left"/></w:pPr>${runs}</w:p><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Second body paragraph.</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded actual Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0, fixed Liberation fonts.
// Plain 12pt body controls: both explicit kerning modes have the same origins.
// The omitted-kern and omitted-docDefaults records also retain these NBSP origins.
// No reference executable runs in this test. Tolerance only covers PDF trace floats.
const references = [
  {family: "Arial", font: "LiberationSans", baseline: 708.75, nextBaseline: 682.9,
    nbsp: [90.1, 98.764, 107.45, 110.8, 119.464], ordinary: [90.1, 98.764, 107.428, 110.752, 119.416], joined: [90.1, 98.764, 107.428, 116.092]},
  {family: "Times New Roman", font: "LiberationSerif", baseline: 708.8, nextBaseline: 682.9,
    nbsp: [90.1, 98.764, 107.45, 110.45, 119.114], ordinary: [90.1, 98.764, 107.428, 110.428, 119.092], joined: [90.1, 98.764, 107.428, 116.092]},
  {family: "Courier New", font: "LiberationMono", baseline: 710, nextBaseline: 683.15,
    nbsp: [90.1, 97.3, 104.5, 111.7, 118.9], ordinary: [90.1, 97.3, 104.5, 111.7, 118.9], joined: [90.1, 97.3, 104.5, 111.7]}
];
const secondOrigins = [90.1, 98.092, 104.764, 110.764, 117.436, 124.108, 130.78, 134.104, 140.776, 147.448, 154.12,
  160.12, 163.444, 170.116, 176.788, 180.784, 187.456, 194.128, 198.124, 204.796, 211.468, 218.14];

for (const route of ["command", "sync"] as const) for (const reference of references)
for (const mode of ["off", "on", "absent", "no defaults"] as const)
for (const kind of ["nbsp", "ordinary", "joined"] as const) {
  if ((mode === "absent" || mode === "no defaults") && kind !== "nbsp" || mode === "no defaults" && reference.family !== "Arial") continue;
  it(`retains recorded ${reference.family} ${kind} glyph portions with kerning ${mode} (${route})`, async () => {
    const text = kind === "nbsp" ? "HH\u00a0HH" : kind === "ordinary" ? "HH HH" : "HHHH";
    const page = await convert(document(reference.family, mode, text), route);
    assert.equal(page.paths.length, 0);
    assert.equal(page.glyphs.map(g => g.unicode).join(""), text + "Second body paragraph.");
    const origins = [...reference[kind], ...secondOrigins];
    for (const [index, glyph] of page.glyphs.entries()) {
      assert.ok(glyph.fontName.endsWith(index < text.length ? reference.font : "LiberationSans"));
      assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
      assert.deepEqual(glyph.matrix.slice(0, 4), [1, 0, 0, 1]);
      assert.ok(Math.abs(glyph.matrix[4] - origins[index]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origins[index]}`);
      const baseline = index < text.length ? reference.baseline : mode === "no defaults" ? 694.95 : reference.nextBaseline;
      assert.ok(Math.abs(glyph.baselineY - baseline) < 0.0001, `glyph ${index} baseline: ${glyph.baselineY}, expected ${baseline}`);
    }
  });
}

// Derived controls: real pairs survive both hardblank boundaries, and equivalent
// XML runs cannot introduce additional completion boundaries.
for (const family of ["Arial", "Times New Roman"])
it(`retains ${family} pair kerning and equivalent runs beside repeated NBSP`, async () => {
  const text = "AVAV\u00a0ToTo\u00a0AVAV";
  const command = await convert(document(family, "on", text), "command");
  const sync = await convert(document(family, "on", text), "sync");
  const split = await convert(document(family, "on", Array.from(text)), "sync");
  const trace = (page: typeof command) => page.glyphs.map(g => [g.unicode, g.fontName, g.fontSize,
    g.matrix.map(value => +value.toFixed(6))]);
  assert.deepEqual(trace(sync), trace(command));
  assert.deepEqual(trace(split), trace(sync));
  assert.deepEqual(split.glyphs.map(g => +g.advanceWidth.toFixed(6)), sync.glyphs.map(g => +g.advanceWidth.toFixed(6)));
  const off = await convert(document(family, "off", text), "sync");
  assert.ok(sync.glyphs[1]!.matrix[4] < off.glyphs[1]!.matrix[4], "the AV pair remains kerned");
});
