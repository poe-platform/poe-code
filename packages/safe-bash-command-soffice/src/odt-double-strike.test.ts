import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

// PDF matrix restarts can differ below numeric serialization precision.
const appearance = (glyph: PdfPlacedGlyph) => ({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize, color: glyph.color,
  matrix: glyph.matrix.map(value => Math.round(value * 1e6) / 1e6), advance: Math.round(glyph.advanceWidth * 1e6) / 1e6});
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
const double = 'style:text-line-through-style="solid" style:text-line-through-type="double"';
for (const route of ["command", "file", "async"] as const)
for (const family of route === "command" ? ["Arial", "Times New Roman", "Courier New"] : ["Arial"])
for (const shaped of route === "command" && family === "Arial" ? [false, true] : [false])
it(`preserves double strikethrough, inheritance and nested resets (${route}, ${family}, shaped=${shaped})`, async () => {
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>` +
    style("Double", "paragraph", double) + style("Child", "paragraph", "", "Double") +
    style("On", "text", double) + style("Inherited", "text", "", "On") +
    style("Single", "text", 'style:text-line-through-style="solid" style:text-line-through-type="single"') +
    style("Off", "text", 'style:text-line-through-type="none"') + style("OffStyle", "text", 'style:text-line-through-style="none"');
  const body = '<text:p text:style-name="Double">A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Off">C<text:span text:style-name="Inherited">D<text:span>E</text:span></text:span>F</text:span>G<text:span text:style-name="Single">H</text:span>I<text:span text:style-name="OffStyle">J</text:span>K</text:p><text:p>L<text:span text:style-name="On">M</text:span>N</text:p>';
  const content = shaped ? body.replaceAll(">A", ">&#x200e;A").replaceAll(">B", ">&#x200e;B").replaceAll(">L", ">&#x200e;L") : body;
  const pdf = await convert(document(content, styles), route), page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "ABCDEFGHIJKLMN");
  for (const glyph of page.glyphs) {
    assert.equal(glyph.fontSize, 18);
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const paths = page.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    });
    assert.equal(paths.length, "ABDEGIKM".includes(glyph.unicode) ? 2 : glyph.unicode === "H" ? 1 : 0, glyph.unicode);
    if (paths.length === 2) {
      // Recorded LibreOffice WASM 2.7.2, 18pt double-strike controls.
      assert.deepEqual(paths.map(path => Math.round(((path.segments[0] as {y: number}).y - glyph.baselineY) * 1000) / 1000), family === "Courier New" ? [5, 2.6] : [5.3, 3.5]);
      for (const path of paths) assert.equal(path.strokeWidth, family === "Courier New" ? 0.8 : 0.6);
    }
    for (const path of paths) for (const [channel, expected] of [["r", 52 / 255], ["g", 102 / 255], ["b", 163 / 255]] as const)
      assert.ok(Math.abs(path.strokeColor![channel] - expected) < 0.00001);
  }
  const plain = await convert(document(content, styles.replaceAll(double, 'style:text-line-through-style="none"')), route);
  assert.deepEqual(page.glyphs.map(appearance), plain.getPage(0).evaluateDisplayList().glyphs.map(appearance), "decoration preserves text, font, size, color and placement");
  assert.equal(plain.getPage(0).evaluateDisplayList().paths.length, 1, "only the explicit single strike remains");
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves double strikethrough source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'style:text-line-through-style="solid" style:text-line-through-type="double"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel double strikethrough conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
it("resolves strikethrough with a one-page storage cache and honors cancellation", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("On", "paragraph", 'style:text-line-through-style="solid" style:text-line-through-type="double"')}${style("Off", "paragraph", 'style:text-line-through-type="none"', "On")}${style("Child", "paragraph", "", "Off")}${style("Single", "paragraph", 'style:text-line-through-style="solid" style:text-line-through-type="single"')}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:p text:style-name="Single">D</text:p>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p"], true)) actual.push((await resolve(element, "paragraph")).strike);
    assert.deepEqual(actual, Array.from({length: 20}, () => ["double", false, undefined, true]).flat());
    controller.abort(new Error("stop strike retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop strike retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});
