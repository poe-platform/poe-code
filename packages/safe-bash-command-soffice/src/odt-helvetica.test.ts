import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, createQuotaFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/odt-helvetica/wasm.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
async function convert(input: Uint8Array) {
  const backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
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
// LibreOfficeDev 24.8.8.0.0 Emscripten. The four Helvetica references and matching
// Arial references are page-identical at 144/288/576 DPI. This offline regression
// checks their body glyph origins and physical outlines, not synchronous parity.
for (const sample of recorded) it(`paints authored ${sample.name} with recorded body glyphs`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-helvetica/${sample.name}.odt`, import.meta.url)));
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

it("inherits authored Helvetica through defaults, automatic styles and nested posture resets", async () => {
  const named = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Helvetica" fo:font-size="14pt"/></style:default-style>' +
    style("Parent", "paragraph", 'fo:font-family="Helvetica" fo:font-weight="bold" fo:font-style="italic"');
  const automatic = style("Child", "paragraph", "", "Parent") + style("Normal", "text", 'fo:font-weight="normal" fo:font-style="normal"') +
    style("Italic", "text", 'fo:font-weight="normal"') + style("Bold", "text", 'fo:font-style="normal"') + style("Unknown", "text", 'fo:font-family="Unavailable" fo:font-weight="normal" fo:font-style="normal"');
  const body = '<text:p>Default</text:p><text:p text:style-name="Child">Both<text:span text:style-name="Normal">Regular<text:span>Nested</text:span></text:span><text:span text:style-name="Italic">Italic</text:span><text:span text:style-name="Bold">Bold</text:span><text:span text:style-name="Unknown">Unknown</text:span>After</text:p><text:p>Default</text:p>';
  const glyphs = (await convert(document(body, automatic, named))).getPage(0).evaluateDisplayList().glyphs;
  const expected = [["Default", "LiberationSans"], ["Both", "LiberationSans-BoldItalic"], ["RegularNested", "LiberationSans"], ["Italic", "LiberationSans-Italic"], ["Bold", "LiberationSans-Bold"], ["Unknown", "Helvetica"], ["After", "LiberationSans-BoldItalic"], ["Default", "LiberationSans"]];
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
  assert.ok(glyphs.every(g => g.fontSize === 14));
});

it("resolves local Helvetica font-face declarations without changing unset, generic or unavailable families", async () => {
  const automatic = style("Local", "paragraph", 'style:font-name="Face"') + style("Inherited", "paragraph", "", "Parent") +
    style("Missing", "paragraph", 'style:font-name="Missing"') + style("Generic", "paragraph", 'fo:font-family="sans-serif"') +
    style("Unknown", "paragraph", 'fo:font-family="Helvetica Neue"') + style("Separate", "paragraph", 'fo:font-family="Liberation Sans"');
  const body = '<text:p>Unset</text:p>' + ["Local", "Inherited", "Missing", "Generic", "Unknown", "Separate"].map(name => `<text:p text:style-name="${name}">${name}</text:p>`).join("") +
    '<table:table><table:table-row><table:table-cell><text:p text:style-name="Local">Cell</text:p></table:table-cell></table:table-row></table:table>';
  const glyphs = (await convert(document(body, automatic, style("Parent", "paragraph", 'style:font-name="Face"'), '<style:font-face style:name="Face" svg:font-family="&quot;hELVeTICA&quot;"/>'))).getPage(0).evaluateDisplayList().glyphs;
  const expected = [["Unset", "Helvetica"], ["Local", "LiberationSans"], ["InheritedMissingGenericUnknown", "Helvetica"], ["Separate", "LiberationSans"], ["Cell", "LiberationSans"]];
  assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
});

for (const alignment of ["left", "center", "right", "justify"]) it(`shares qualified sans metrics across wrapped ${alignment} body portions and spaces`, async () => {
  const displays = [];
  for (const family of ["Arial", "Helvetica"]) {
    const automatic = `<style:style style:name="Body" style:family="paragraph"><style:paragraph-properties fo:text-align="${alignment}"/><style:text-properties fo:font-family="${family}" fo:font-size="12.5pt"/></style:style>` +
      style("Color", "text", 'fo:color="#0000ff"');
    const body = `<text:p text:style-name="Body">${'Abc<text:span text:style-name="Color"> Def</text:span><text:s/>MW xyz 123 '.repeat(8)}End<text:s text:c="2"/></text:p>`;
    displays.push((await convert(document(body, automatic))).getPage(0).evaluateDisplayList());
  }
  assert.ok(new Set(displays[0]!.glyphs.map(g => g.baselineY)).size > 1);
  assert.deepEqual(displays[1], displays[0]);
});

it("retains exact authored Helvetica identity across bounded storage and UTF-8 portions", async () => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {openRetainedXml} = await import("@poe-code/office-xml");
  const {SpanMap} = await import("./retained-office-xml.js");
  const {RetainedOfficeBlocks} = await import("./retained-office-blocks.js");
  const {retainOdtBlocks} = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1), text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Parent", "paragraph", 'fo:font-family="hELVeTICA"')}${style("Unknown", "text", 'fo:font-family="Unavailable"')}</styles><text:p text:style-name="Parent">${text}<text:s text:c="2"/><text:span text:style-name="Unknown">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const decoder = new TextDecoder(); let actual = "";
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.fontFamily, part.sourceFontFamily]);
    assert.deepEqual(spans, [[0, 16386, "Helvetica", "hELVeTICA"], [16386, 2, "Helvetica", "hELVeTICA"], [16388, 1, "Helvetica", undefined], [16389, 1, "Helvetica", "hELVeTICA"]]);
    const reason = new Error("cancel Helvetica retention"); controller.abort(reason);
    await assert.rejects(retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal)), {message: "Operation cancelled."});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "publication cancellation"] as const)
it(`keeps authored Helvetica input and existing PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-helvetica/Helvetica-bolditalic.odt", import.meta.url)));
  const previous = encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel Helvetica publication");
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

// Existing synchronous output from the recorded matrix, not the actual WASM
// reference. These preserve its separate raster residuals without claiming parity.
const synchronous: {name: string; displaySha256: string}[] = JSON.parse(await readFile(new URL("./fixtures/odt-helvetica/sync-preservation.json", import.meta.url), "utf8"));
for (const sample of synchronous) it(`preserves separate synchronous ${sample.name} output`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-helvetica/${sample.name}.odt`, import.meta.url))), files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!), page = pdf.getPage(0);
  assert.equal(pdf.pageCount, 1);
  assert.equal(createHash("sha256").update(JSON.stringify({page: [page.width, page.height], display: page.evaluateDisplayList()})).digest("hex"), sample.displaySha256);
});
