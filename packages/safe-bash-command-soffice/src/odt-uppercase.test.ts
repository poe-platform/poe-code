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
// Recorded LibreOffice WASM 2.7.2 paints and extracts ABC DEF at the authored size.
for (const route of ["command", "sync"] as const)
for (const family of route === "command" ? ["Arial", "Times New Roman", "Courier New"] : ["Arial"])
it(`imports uppercase from direct, inherited and span styles (${route}, ${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const on = 'fo:text-transform="uppercase"', off = 'fo:text-transform="none"';
  const input = document('<text:p>aBc deF</text:p><text:p text:style-name="Direct">aBc deF</text:p><text:p text:style-name="Child">aBc deF</text:p><text:p><text:span text:style-name="Span">aBc deF</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">aBc deF</text:span></text:p><text:p text:style-name="Off">aBc deF</text:p>',
    defaults + style("Base", "paragraph", on), style("Direct", "paragraph", on) + style("Child", "paragraph", "", "Base") + style("Span", "text", on) + style("Reset", "text", off) + style("Off", "paragraph", off, "Base"));
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, 42);
  for (let line = 0; line < 6; line++) {
    const active = line > 0 && line < 4, row = glyphs.slice(line * 7, line * 7 + 7);
    assert.equal(row.map(g => g.unicode).join(""), active ? "ABC DEF" : "aBc deF");
    for (const [index, glyph] of row.entries()) {
      const plain = glyphs[index]!;
      assert.ok(Math.abs(glyph.fontSize - plain.fontSize) < 0.001);
      assert.equal(glyph.fontName, plain.fontName);
      assert.deepEqual(glyph.color, plain.color);
      assert.equal(glyph.baselineY, row[0]!.baselineY);
      if (route === "command") {
        assert.equal(plain.fontSize, 18);
        assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      }
    }
  }
});

for (const route of ["command", "sync", "async", "file"] as const)
it(`restores uppercase across nested spans and Unicode word boundaries (${route})`, async () => {
  const token = "éß aB-", on = 'fo:text-transform="uppercase"', off = 'fo:text-transform="none"';
  const styles = style("On", "paragraph", on) + style("Span", "text", on) + style("Child", "text", "", "Span") + style("Reset", "text", off);
  const body = `<text:p text:style-name="On">${token}<text:span text:style-name="Reset">${token}<text:span text:style-name="Child">${token}<text:span>${token}</text:span></text:span>${token}</text:span>${token}</text:p><text:p>${token}</text:p>`;
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles.replaceAll(on, off)), route)).getPage(0).evaluateDisplayList().glyphs;
  const active = [true, false, true, true, false, true, false];
  assert.equal(glyphs.map(g => g.unicode).join(""), active.map(value => value ? "Éẞ AB-" : token).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.fontSize - plain[index]!.fontSize) < 0.001);
    // Uppercase sharp-s uses the existing embedded fallback font.
    assert.ok([plain[index]!.fontName, "LiberationSans"].includes(glyph.fontName));
    assert.deepEqual(glyph.color, plain[index]!.color);
  }
  assert.deepEqual(glyphs.slice(-token.length).map(g => g.matrix), plain.slice(-token.length).map(g => g.matrix));
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves uppercase source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'fo:text-transform="uppercase"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel uppercase conversion");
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
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties fo:text-transform="uppercase"/></style:default-style>' +
    style("On", "paragraph", 'fo:text-transform="uppercase"') + style("Off", "paragraph", 'fo:text-transform="none"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'fo:text-transform="none"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).caps);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false, true, undefined, false]).flat());
    controller.abort(new Error("stop uppercase retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop uppercase retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});


for (const route of ["command", "sync"] as const)
it(`wraps Unicode uppercase expansions without moving adjacent styles (${route})`, async () => {
  const text = "aﬃéß deF ".repeat(16).trim();
  const properties = 'fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" fo:letter-spacing="0.5pt" style:text-underline-style="solid" style:text-scale="125%"';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties ${properties}/></style:default-style>`;
  const styles = defaults + style("On", "text", 'fo:text-transform="uppercase"') + style("Plain", "text", 'fo:text-transform="none"') + style("Tail", "text", 'fo:font-size="12pt" fo:color="#A33466"');
  const body = (value: string, name: string) => `<text:p>Before <text:span text:style-name="${name}">${value}</text:span><text:span text:style-name="Tail"> tail</text:span></text:p>`;
  const actual = (await convert(document(body(text, "On"), styles), route)).getPage(0).evaluateDisplayList();
  const expected = (await convert(document(body(text.replaceAll("ß", "ẞ").toUpperCase(), "Plain"), styles), route)).getPage(0).evaluateDisplayList();
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 1);
  assert.deepEqual(actual.glyphs, expected.glyphs);
  assert.deepEqual(actual.paths, expected.paths);
});

for (const route of [runSofficeCliSync, runSofficeCli]) it(`preserves original uppercase text in text exports (${route.name})`, async () => {
  const input = document('<text:p text:style-name="On">aBc éß deF</text:p>', style("On", "paragraph", 'fo:text-transform="uppercase"'));
  const files = new Map([["/input.odt", input]]);
  const result = await route(["--convert-to", "txt", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.txt")).includes("aBc éß deF"));
  assert.deepEqual(files.get("/input.odt"), input);
});
