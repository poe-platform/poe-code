import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "file" | "async" = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    if (route !== "async") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
function paint(glyph: PdfPlacedGlyph, outlined: boolean) {
  assert.equal(glyph.renderMode ?? 0, outlined ? 2 : 0, `paint mode for ${glyph.unicode}`);
  const color = outlined ? {r: 1, g: 1, b: 1} : {r: 0.203922, g: 0.4, b: 0.639216};
  for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(glyph.color[channel] - color[channel]) < 0.00001);
  if (outlined) {
    assert.ok(glyph.outline?.segments.length, "font glyph contours are available");
    assert.deepEqual(glyph.outline.fillColor, {r: 1, g: 1, b: 1});
    assert.equal(glyph.outline.strokeWidth, 0.25);
    for (const [channel, expected] of [["r", 52 / 255], ["g", 102 / 255], ["b", 163 / 255]] as const)
      assert.ok(Math.abs(glyph.outline.strokeColor![channel] - expected) < 0.00001);
  }
}
// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2): 18pt Test, white
// interiors and foreground-colored contours for paragraph/inherited/span only.
for (const family of ["arial", "times", "courier"])
for (const variant of ["plain", "paragraph", "inherited", "span", "reset", "off"])
it(`retains ODT ${family} ${variant} text outline`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-text-outline/${family}-${variant}.odt`, import.meta.url)));
  const pdf = await convert(input), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Test");
  const outlined = ["paragraph", "inherited", "span"].includes(variant);
  for (const glyph of glyphs) {
    paint(glyph, outlined);
    assert.equal(glyph.fontSize, 18);
    assert.equal(glyph.fontName, family === "arial" ? "LiberationSans" : family === "times" ? "LiberationSerif" : "LiberationMono");
  }
});
for (const route of ["file", "async"] as const) it(`retains outline through the public ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-text-outline/arial-paragraph.odt", import.meta.url)));
  const pdf = await convert(input, route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "Test");
  for (const glyph of glyphs) {paint(glyph, true); assert.equal(glyph.fontSize, 18);}
});
it("resolves defaults, paragraph/text parents and nested explicit resets without leaking outline", async () => {
  const styles = (enabled: boolean) => `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" style:text-outline="${enabled}"/></style:default-style>` +
    style("Parent", "paragraph", `style:text-outline="${enabled}"`) + style("Child", "paragraph", "", "Parent") +
    style("OffP", "paragraph", 'style:text-outline="false"', "Parent") + style("OffChild", "paragraph", "", "OffP") +
    style("On", "text", `style:text-outline="${enabled}"`) + style("OnChild", "text", "", "On") +
    style("Off", "text", 'style:text-outline="false"', "On") + style("OffChild", "text", "", "Off");
  const body = '<text:p text:style-name="Child">A<text:span text:style-name="OffChild">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffChild">I<text:span text:style-name="On">J</text:span>K</text:p>';
  const actual = (await convert(document(body, styles(true)))).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles(false)))).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "ABCDEFGHIJK");
  const geometry = (g: PdfPlacedGlyph) => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix, advance: g.advanceWidth});
  assert.deepEqual(actual.map(geometry), plain.map(geometry));
  for (const glyph of actual) paint(glyph, "ACDFGHJ".includes(glyph.unicode));
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves outlined source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'style:text-outline="true"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel outline conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
it("resolves outline with a one-page storage cache and honors cancellation", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("On", "paragraph", 'style:text-outline="true"')}${style("Off", "paragraph", 'style:text-outline="false"', "On")}${style("Child", "paragraph", "", "Off")}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p"], true)) actual.push((await resolve(element, "paragraph")).outline);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false]).flat());
    controller.abort(new Error("stop outline retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop outline retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
