import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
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
    if (route === "sync" || route === "async") assert.deepEqual([...files.keys()].sort(), ["/input.odt", "/input.pdf"]);
    if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "async" || route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function paint(glyphs: readonly PdfPlacedGlyph[], shadowed: string, route: "command" | "sync" = "command") {
  const color = route === "sync" ? {r: 0, g: 0, b: 0} : {r: 52 / 255, g: 102 / 255, b: 163 / 255};
  const foreground = glyphs.filter(g => g.actualText !== ""), shadows = glyphs.filter(g => g.actualText === "");
  assert.equal(shadows.map(g => g.unicode).join(""), shadowed, "only enabled text has a shadow artifact");
  for (const glyph of foreground) {
    assert.equal(glyph.renderMode ?? 0, 0);
    for (const [channel, expected] of [["r", color.r], ["g", color.g], ["b", color.b]] as const)
      assert.ok(Math.abs(glyph.color[channel] - expected) < 0.00001);
  }
  for (const glyph of shadows) {
    const gray = route === "sync" ? 192 / 255 : 0;
    assert.deepEqual(glyph.color, {r: gray, g: gray, b: gray});
    const source = foreground.find(g => g.unicode === glyph.unicode)!;
    assert.equal(glyph.fontName, source.fontName);
    assert.equal(glyph.fontSize, source.fontSize);
    assert.ok(glyph.matrix[4] > source.matrix[4], "shadow is offset right");
    assert.ok(glyph.baselineY < source.baselineY, "shadow is offset down");
  }
  return foreground;
}
// Recorded LibreOffice WASM converter 2.7.2: paragraph/inherited/span cases
// retain shadow paint; plain/reset/off cases remain plain across all three fonts.
for (const route of ["command", "sync"] as const)
for (const family of route === "command" ? ["arial", "times", "courier"] : ["arial"])
for (const variant of ["plain", "paragraph", "inherited", "span", "reset", "off"])
it(`retains ODT ${family} ${variant} text shadow (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-text-shadow/${family}-${variant}.odt`, import.meta.url)));
  const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const foreground = paint(glyphs, ["paragraph", "inherited", "span"].includes(variant) ? "Test" : "", route);
  assert.equal(foreground.map(g => g.unicode).join(""), "Test");
  assert.equal(pdf.getPage(0).extractText().trim(), "Test");
  for (const glyph of foreground) {
    assert.equal(glyph.fontSize, route === "sync" ? 11 : 18);
    assert.equal(glyph.fontName, family === "arial" ? "Helvetica" : family === "times" ? "Times-Roman" : "LiberationMono");
  }
});
for (const route of ["file", "async"] as const) it(`retains shadow through the public ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-text-shadow/arial-paragraph.odt", import.meta.url)));
  const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const foreground = paint(glyphs, "Test");
  assert.equal(foreground.map(g => g.unicode).join(""), "Test");
  for (const glyph of foreground) assert.equal(glyph.fontSize, 18);
});
for (const route of ["command", "sync"] as const)
it(`resolves defaults, paragraph/text parents and nested explicit resets without leaking shadow (${route})`, async () => {
  const styles = (enabled: boolean) => `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" fo:text-shadow="${enabled ? "1pt 1pt" : "none"}"/></style:default-style>` +
    style("Parent", "paragraph", `fo:text-shadow="${enabled ? "1pt 1pt" : "none"}"`) + style("Child", "paragraph", 'style:text-combine="none" style:text-scale="100%" style:text-outline="false" fo:font-variant="normal" fo:text-transform="none"', "Parent") +
    style("OffP", "paragraph", 'fo:text-shadow="none"', "Parent") + style("OffChild", "paragraph", "", "OffP") +
    style("On", "text", `fo:text-shadow="${enabled ? "1pt 1pt" : "none"}"`) + style("OnChild", "text", "", "On") +
    style("Off", "text", 'fo:text-shadow="none"', "On") + style("OffChild", "text", "", "Off");
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p>';
  const actual = (await convert(document(body, styles(true)), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles(false)), route)).getPage(0).evaluateDisplayList().glyphs;
  const foreground = paint(actual, "ACDFGHJ", route);
  assert.equal(foreground.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix, advance: g.advanceWidth});
  assert.deepEqual(foreground.map(geometry), plain.map(geometry));
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves shadowed source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'fo:text-shadow="1pt 1pt"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel shadow conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
it("resolves shadow with a one-page storage cache and honors cancellation", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("On", "paragraph", 'fo:text-shadow="1pt 1pt"')}${style("Off", "paragraph", 'fo:text-shadow="none"', "On")}${style("Child", "paragraph", "", "Off")}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p"], true)) actual.push((await resolve(element, "paragraph")).shadow);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false]).flat());
    controller.abort(new Error("stop shadow retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop shadow retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
