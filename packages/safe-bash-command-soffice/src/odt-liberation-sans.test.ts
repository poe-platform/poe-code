import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, createQuotaFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const recorded: {name: string; inputSha256: string; page: number[]; text: string; font: string; size: number; x: number[]; y: number; outlineSha256: string}[] =
  JSON.parse(await readFile(new URL("./fixtures/odt-liberation-sans/recorded.json", import.meta.url), "utf8"));
async function convert(input: Uint8Array) {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand({limits: {maxInputBytes: input.length, maxOutputBytes: 1024 * 1024}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded Matbee 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. All four Liberation Sans reference pages
// equal the matching Arial reference at 144/288/576 DPI. Check physical outlines
// and origins offline; synchronous raster residuals are a separate contract.
for (const sample of recorded) it(`paints ${sample.name} with recorded WASM glyphs`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-liberation-sans/${sample.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const pdf = await convert(input), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], sample.page);
  assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of display.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.00005, `glyph ${index}: x=${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.baselineY - sample.y) < 0.00005);
  }
  const outlines = display.glyphs.map(g => g.outline?.segments.map(s => Object.fromEntries(Object.entries(s).map(([key, value]) =>
    [key, typeof value === "number" ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
  assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
});

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(body: string, automatic = "", named = "", faces = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:font-face-decls>${faces}</office:font-face-decls><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${named}</office:styles></office:document-styles>`)
  });
}

it("inherits Liberation Sans defaults and restores explicit family and posture overrides", async () => {
  const named = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Liberation Sans" fo:font-size="14pt"/></style:default-style>' +
    style("Parent", "paragraph", 'fo:font-family="Liberation Sans" fo:font-weight="bold" fo:font-style="italic"');
  const automatic = style("Child", "paragraph", "", "Parent") + style("Normal", "text", 'fo:font-weight="normal" fo:font-style="normal"') +
    style("Mono", "text", 'fo:font-family="Courier New"') + style("Unknown", "text", 'fo:font-family="Unavailable" fo:font-weight="normal" fo:font-style="normal"');
  const body = '<text:p>Default</text:p><text:p text:style-name="Child">Both<text:span text:style-name="Normal">Regular<text:span text:style-name="Mono">Mono</text:span>Regular</text:span><text:span text:style-name="Unknown">Unknown</text:span>After</text:p>';
  const glyphs = (await convert(document(body, automatic, named))).getPage(0).evaluateDisplayList().glyphs;
  const expected = [["Default", "LiberationSans"], ["Both", "LiberationSans-BoldItalic"], ["Regular", "LiberationSans"], ["Mono", "LiberationMono"], ["Regular", "LiberationSans"], ["Unknown", "Helvetica"], ["After", "LiberationSans-BoldItalic"]];
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
  assert.ok(glyphs.every(g => g.fontSize === 14));
});

it("resolves local Liberation Sans faces without changing unset, generic or missing families", async () => {
  const automatic = style("Local", "paragraph", 'style:font-name="Face"') + style("Missing", "paragraph", 'style:font-name="Missing"') +
    style("Generic", "paragraph", 'fo:font-family="sans-serif"') + style("Unknown", "paragraph", 'fo:font-family="Liberation Sans Unknown"');
  const body = '<text:p>Unset</text:p>' + ["Local", "Missing", "Generic", "Unknown"].map(name => `<text:p text:style-name="${name}">${name}</text:p>`).join("") +
    '<table:table><table:table-row><table:table-cell><text:p text:style-name="Local">Cell</text:p></table:table-cell></table:table-row></table:table>';
  const glyphs = (await convert(document(body, automatic, "", '<style:font-face style:name="Face" svg:font-family="&quot;lIBeration Sans&quot;"/>'))).getPage(0).evaluateDisplayList().glyphs;
  const expected = [["Unset", "Helvetica"], ["Local", "LiberationSans"], ["MissingGenericUnknown", "Helvetica"], ["Cell", "LiberationSans"]];
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
});

for (const alignment of ["left", "center", "right", "justify"]) it(`matches Arial across wrapped ${alignment} Liberation Sans portions`, async () => {
  const displays = [];
  for (const family of ["Arial", "Liberation Sans"]) {
    const automatic = `<style:style style:name="Body" style:family="paragraph"><style:paragraph-properties fo:text-align="${alignment}"/><style:text-properties fo:font-family="${family}" fo:font-size="12.5pt"/></style:style>` +
      style("Color", "text", 'fo:color="#0000ff"') + style("Size", "text", 'fo:font-size="14pt"') + style("Posture", "text", 'fo:font-style="italic"');
    const body = `<text:p text:style-name="Body">${'Abc<text:span text:style-name="Color"> Def</text:span><text:s/>MW <text:span text:style-name="Size">xyz</text:span> <text:span text:style-name="Posture">123</text:span> '.repeat(4)}End<text:s text:c="2"/></text:p>`;
    displays.push((await convert(document(body, automatic))).getPage(0).evaluateDisplayList());
  }
  assert.ok(new Set(displays[0]!.glyphs.map(g => g.baselineY)).size > 1);
  // Alias equivalence only: Arial has separate recorded boundary residuals.
  assert.equal(createHash("sha256").update(JSON.stringify(displays[1])).digest("hex"),
    createHash("sha256").update(JSON.stringify(displays[0])).digest("hex"));
});

it("keeps exact Liberation Sans identity in bounded retained UTF-8 style spans", async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1), text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Parent", "paragraph", 'fo:font-family="lIBeration Sans"')}${style("Unknown", "text", 'fo:font-family="Unavailable"')}</styles><text:p text:style-name="Parent">${text}<text:span text:style-name="Unknown">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.fontFamily, part.sourceFontFamily]);
    assert.deepEqual(spans, [[0, 16386, "Helvetica", "lIBeration Sans"], [16386, 1, "Helvetica", undefined], [16387, 1, "Helvetica", "lIBeration Sans"]]);
    controller.abort(new Error("cancel Liberation Sans retention"));
    await assert.rejects(retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal)), {message: "Operation cancelled."});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "publication cancellation"] as const)
it(`keeps Liberation Sans input and previous PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-liberation-sans/Liberation-Sans-bolditalic.odt", import.meta.url)));
  const previous = encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel Liberation Sans publication");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "publication cancellation") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "publication cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
