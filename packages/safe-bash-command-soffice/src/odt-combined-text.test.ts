import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/odt-combined-text/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync" = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    if (route !== "async" && route !== "sync") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "async" || route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.15) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Unbreakable text stays on the first reduced row; words share two row origins.
for (const sample of measurements)
it(`retains combined ODT text: ${sample.family} ${sample.text} ${sample.mode}`, async () => {
  const families: Record<string, string> = {arial: "Arial", times: "Times New Roman", courier: "Courier New"};
  const family = families[sample.family]!;
  const on = 'style:text-combine="lines"', off = 'style:text-combine="none"';
  const styles = style("Base", "paragraph", `fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" ${sample.mode === "inherited" ? on : ""}`);
  const automatic = style("P", "paragraph", sample.mode === "paragraph" || sample.mode === "reset" && !sample.surrounding ? on : sample.mode === "off" ? off : "", "Base") +
    style("T", "text", sample.mode === "span" || sample.surrounding && sample.mode === "reset" ? on : off) + style("Reset", "text", off);
  const value = sample.surrounding ? `Prefix <text:span text:style-name="T">${sample.mode === "reset" ? `<text:span text:style-name="Reset">${sample.text}</text:span>` : sample.text}</text:span> Suffix`
    : sample.mode === "span" || sample.mode === "reset" ? `<text:span text:style-name="T">${sample.text}</text:span>` : sample.text;
  const pdf = await convert(document(`<text:p text:style-name="P">${value}</text:p>`, styles, automatic));
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(pdf.pageCount, 1);
  assert.equal(pdf.getPage(0).extractText().split("\n").join("").trim(), sample.surrounding ? `Prefix ${sample.text} Suffix` : sample.text);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.char).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.fontSize, expected.size);
    assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    const faces: Record<string, string[]> = {arial: ["Helvetica", "LiberationSans"], times: ["Times", "LiberationSerif"], courier: ["Courier", "LiberationMono"]};
    assert.ok(faces[sample.family]!.some(face => glyph.fontName.includes(face)), glyph.fontName);
    close(glyph.matrix[4], expected.xy[0]!, "recorded x", 0.35);
    close(792 - glyph.baselineY, expected.xy[1]!, "recorded baseline");
  }
});

for (const route of ["command", "sync"] as const)
it(`keeps named inheritance, nested resets and surrounding text (${route})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties style:text-combine="lines"/></style:default-style>' +
    style("Off", "paragraph", 'style:text-combine="none"') + style("P", "paragraph", "", "Off") +
    style("On", "text", 'style:text-combine="lines"') + style("Child", "text", "", "On") +
    style("Reset", "text", 'style:text-combine="none"', "On") + style("ResetChild", "text", "", "Reset");
  const body = '<text:p text:style-name="P">P<text:span text:style-name="Child">AB CD<text:span text:style-name="ResetChild">R<text:span>S</text:span></text:span>EF GH</text:span>Z</text:p><text:p>12 34</text:p>';
  const pdf = await convert(document(body, styles), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), "PABCDRSEFGHZ1234");
  const size = glyphs[0]!.fontSize;
  for (const glyph of glyphs) assert.equal(glyph.fontSize, "PRSZ".includes(glyph.unicode) ? size : size / 2, glyph.unicode);
  for (const [a, b] of [["A", "C"], ["E", "G"], ["1", "3"]]) {
    const first = glyphs.find(g => g.unicode === a)!, second = glyphs.find(g => g.unicode === b)!;
    close(first.matrix[4], second.matrix[4], "shared row origin", 0.001);
    assert.ok(first.baselineY > second.baselineY);
  }
});

for (const route of ["file", "async"] as const)
it(`exposes combined text through ${route}`, async () => {
  const pdf = await convert(document('<text:p text:style-name="On">AB CD</text:p>', style("On", "paragraph", 'style:text-combine="lines" fo:font-size="18pt"')), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.ok(glyphs.every(g => g.fontSize === 9));
  assert.ok(glyphs[0]!.baselineY > glyphs[2]!.baselineY);
});

it("retains combine and UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "a".repeat(16383) + "éB";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("Bold", "paragraph", 'style:text-combine="lines"')}${style("Reset", "text", 'style:text-combine="none"')}</styles><text:p text:style-name="Bold">${text}<text:s text:c="2"/><text:span text:style-name="Reset">C</text:span>D</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    let actual = "";
    const decoder = new TextDecoder();
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    assert.equal(actual + decoder.decode(), text + "  CD");
    const spans = [];
    for await (const part of blocks.styles(blocks.snapshot(), 0)) spans.push([part.start, part.length, part.combine]);
    assert.deepEqual(spans, [[0, 16386, true], [16386, 2, true], [16388, 1, undefined], [16389, 1, true]]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const)
it(`preserves source, previous PDF and cleanup on combine ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Bold">Abc Def</text:p>', style("Bold", "paragraph", 'style:text-combine="lines"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel combine conversion");
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("retains inherited defaults and resets with one storage cache page", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties style:text-combine="lines"/></style:default-style>' +
    style("On", "paragraph", 'style:text-combine="lines"') + style("Off", "paragraph", 'style:text-combine="none"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'style:text-combine="none"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).combine);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false, true, undefined, false]).flat());
    controller.abort(new Error("stop combine retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop combine retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
