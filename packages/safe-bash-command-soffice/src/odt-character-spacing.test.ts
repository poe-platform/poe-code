import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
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
    if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load((route === "async" || route === "sync") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Relative glyph positions recorded from LibreOffice WASM 2.7.2, 18pt aBc deF.
const samples = [
  {"family": "Arial", "value": "1.5pt", "advances": [0.0, 11.484, 24.966, 35.442, 41.922, 53.406, 64.908]},
  {"family": "Times New Roman", "value": "1.5pt", "advances": [0.0, 9.468, 22.95, 32.418, 38.394, 48.87, 58.338]},
  {"family": "Courier New", "value": "1.5pt", "advances": [0.0, 12.276, 24.552, 36.846, 49.122, 61.398, 73.674]},
  {"family": "Arial", "value": "-0.75pt", "advances": [0.0, 9.252, 20.502, 28.746, 32.994, 42.246, 51.516]},
  {"family": "Times New Roman", "value": "-0.75pt", "advances": [0.0, 7.236, 18.486, 25.722, 29.466, 37.71, 44.946]},
  {"family": "Courier New", "value": "-0.75pt", "advances": [0.0, 10.044, 20.088, 30.15, 40.194, 50.238, 60.282]}
];
for (const route of ["command", "sync"] as const)
for (const sample of route === "sync" ? samples.filter(sample => sample.family === "Arial") : samples) it(`retains ${sample.family} ${sample.value} from automatic, named and span styles (${route})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const enabled = `fo:letter-spacing="${sample.value}"`;
  const styles = defaults + style("Base", "paragraph", enabled);
  const automatic = style("Direct", "paragraph", enabled) + style("Child", "paragraph", "", "Base") +
    style("Span", "text", enabled) + style("Reset", "text", 'fo:letter-spacing="normal"') + style("Off", "paragraph", 'fo:letter-spacing="normal"', "Base");
  const body = '<text:p>aBc deF</text:p><text:p text:style-name="Direct">aBc deF</text:p><text:p text:style-name="Child">aBc deF</text:p><text:p><text:span text:style-name="Span">aBc deF</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">aBc deF</text:span></text:p><text:p text:style-name="Off">aBc deF</text:p>';
  const page = (await convert(document(body, styles, automatic), route)).getPage(0).evaluateDisplayList();
  const lines = [...new Set(page.glyphs.map(g => g.baselineY))].map(y => page.glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 6);
  for (const [lineIndex, glyphs] of lines.entries()) {
    assert.equal(glyphs.map(g => g.unicode).join(""), "aBc deF");
    const enabled = lineIndex > 0 && lineIndex < 4;
    for (const [index, glyph] of glyphs.entries()) {
      const original = lines[0]![index]!;
      assert.equal(glyph.fontSize, route === "sync" ? original.fontSize : 18); assert.equal(glyph.fontName, original.fontName);
      assert.deepEqual(glyph.color, original.color);
      if (route !== "sync") assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      // The renderer places the blank at the end of positive tracking; check visible glyph positions.
      if (route === "sync" && glyph.unicode === " ") continue;
      const advance = glyph.matrix[4] - glyphs[0]!.matrix[4];
      const expected = enabled && route !== "sync" ? sample.advances[index]!
        : original.matrix[4] - lines[0]![0]!.matrix[4] + (enabled ? index * (sample.value === "1.5pt" ? 1.5 : -0.75) : 0);
      assert.ok(Math.abs(advance - expected) < 0.07, `${lineIndex}:${index}: ${advance} versus ${expected}`);
    }
  }
});
for (const route of ["command", "file", "async", "sync"] as const)
for (const value of (route === "command" || route === "sync") ? ["1.5pt", "-0.75pt"] : ["1.5pt"])
it(`restores nested spacing and adjacent Unicode text (${route}, ${value})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' +
    style("On", "paragraph", `fo:letter-spacing="${value}"`) + style("Span", "text", `fo:letter-spacing="${value}"`) + style("Child", "text", "", "Span") +
    style("Reset", "text", 'fo:letter-spacing="normal"') + style("Zero", "text", 'fo:letter-spacing="0pt"');
  const body = '<text:p text:style-name="On">éH<text:span text:style-name="Reset">éH<text:span text:style-name="Child">éH<text:span>éH</text:span></text:span>éH</text:span>éH<text:span text:style-name="Zero">éH</text:span>éH</text:p><text:p>éH</text:p>';
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles.replaceAll(`fo:letter-spacing="${value}"`, 'fo:letter-spacing="normal"')), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "éH".repeat(9));
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontSize, route === "sync" ? plain[index]!.fontSize : 18); assert.equal(glyph.fontName, plain[index]!.fontName); assert.deepEqual(glyph.color, plain[index]!.color);
  }
  for (let pair = 0; pair < 9; pair++) {
    const at = pair * 2, distance = glyphs[at + 1]!.matrix[4] - glyphs[at]!.matrix[4];
    const normal = plain[at + 1]!.matrix[4] - plain[at]!.matrix[4];
    const tracking = [0, 2, 3, 5, 7].includes(pair) ? (value === "1.5pt" ? 1.5 : -0.75) : 0;
    assert.ok(Math.abs(distance - normal - tracking) < 0.03, `${pair}: ${distance - normal} versus ${tracking}`);
  }
  for (let index = glyphs.length - 2; index < glyphs.length; index++) {
    assert.deepEqual(glyphs[index]!.matrix, plain[index]!.matrix);
    assert.deepEqual(glyphs[index]!.bbox, plain[index]!.bbox);
  }
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves character spacing source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'fo:letter-spacing="1.5pt"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel character spacing conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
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
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties fo:letter-spacing="1.5pt"/></style:default-style>' +
    style("On", "paragraph", 'fo:letter-spacing="-0.75pt"') + style("Off", "paragraph", 'fo:letter-spacing="normal"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'fo:letter-spacing="0pt"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).characterSpacing);
    assert.deepEqual(actual, Array.from({length: 20}, () => [-15, 0, 30, undefined, 0]).flat());
    controller.abort(new Error("stop spacing retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop spacing retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

it("inherits synchronous paragraph defaults and preserves normal and zero resets", async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:letter-spacing="1.5pt"/></style:default-style>';
  const styles = style("Off", "paragraph", 'fo:letter-spacing="normal"') + style("Child", "paragraph", "", "Off") +
    style("Zero", "text", 'fo:letter-spacing="0pt"');
  const body = '<text:p>éH</text:p><text:p text:style-name="Child">éH</text:p><text:p><text:span text:style-name="Zero">éH</text:span></text:p><text:p><text:span>éH</text:span></text:p>';
  const glyphs = (await convert(document(body, defaults + styles), "sync")).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles), "sync")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "éH".repeat(4));
  for (let pair = 0; pair < 4; pair++) {
    const at = pair * 2;
    const delta = glyphs[at + 1]!.matrix[4] - glyphs[at]!.matrix[4] - (plain[at + 1]!.matrix[4] - plain[at]!.matrix[4]);
    assert.ok(Math.abs(delta - (pair === 0 || pair === 3 ? 1.5 : 0)) < 0.03);
  }
});
