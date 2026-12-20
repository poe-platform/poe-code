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
// LibreOffice WASM 2.7.2 paints lowercase a/c/d/e at 80%, authored B/F at 100%.
for (const route of ["command", "sync"] as const)
for (const family of route === "command" ? ["Arial", "Times New Roman", "Courier New"] : ["Arial"])
it(`imports small caps from direct, inherited and span styles (${route}, ${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const on = 'fo:font-variant="small-caps"', off = 'fo:font-variant="normal"';
  const input = document('<text:p>aBc deF</text:p><text:p text:style-name="Direct">aBc deF</text:p><text:p text:style-name="Child">aBc deF</text:p><text:p><text:span text:style-name="Span">aBc deF</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">aBc deF</text:span></text:p><text:p text:style-name="Off">aBc deF</text:p>',
    defaults + style("Base", "paragraph", on), style("Direct", "paragraph", on) + style("Child", "paragraph", "", "Base") + style("Span", "text", on) + style("Reset", "text", off) + style("Off", "paragraph", off, "Base"));
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, 42);
  for (let line = 0; line < 6; line++) {
    const active = line > 0 && line < 4, row = glyphs.slice(line * 7, line * 7 + 7);
    assert.equal(row.map(g => g.unicode).join(""), active ? "ABC DEF" : "aBc deF");
    for (const [index, glyph] of row.entries()) {
      const plain = glyphs[index]!;
      assert.ok(Math.abs(glyph.fontSize - plain.fontSize * (active && [0, 2, 4, 5].includes(index) ? 0.8 : 1)) < 0.001);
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
it(`restores small caps across nested spans and Unicode word boundaries (${route})`, async () => {
  const token = "éß aB-", on = 'fo:font-variant="small-caps"', off = 'fo:font-variant="normal"';
  const styles = style("On", "paragraph", on) + style("Span", "text", on) + style("Child", "text", "", "Span") + style("Reset", "text", off);
  const body = `<text:p text:style-name="On">${token}<text:span text:style-name="Reset">${token}<text:span text:style-name="Child">${token}<text:span>${token}</text:span></text:span>${token}</text:span>${token}</text:p><text:p>${token}</text:p>`;
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles.replaceAll(on, off)), route)).getPage(0).evaluateDisplayList().glyphs;
  const active = [true, false, true, true, false, true, false];
  assert.equal(glyphs.map(g => g.unicode).join(""), active.map(value => value ? "Éẞ AB-" : token).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    const reduced = active[Math.floor(index / token.length)] && [0, 1, 3].includes(index % token.length);
    assert.ok(Math.abs(glyph.fontSize - plain[index]!.fontSize * (reduced ? 0.8 : 1)) < 0.001);
    // Uppercase sharp-s uses the existing embedded fallback font.
    assert.ok([plain[index]!.fontName, "LiberationSans"].includes(glyph.fontName));
    assert.deepEqual(glyph.color, plain[index]!.color);
  }
  assert.deepEqual(glyphs.slice(-token.length).map(g => g.matrix), plain.slice(-token.length).map(g => g.matrix));
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves small caps source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'fo:font-variant="small-caps"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel small caps conversion");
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
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties fo:font-variant="small-caps"/></style:default-style>' +
    style("On", "paragraph", 'fo:font-variant="small-caps"') + style("Off", "paragraph", 'fo:font-variant="normal"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'fo:font-variant="normal"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).smallCaps);
    assert.deepEqual(actual, Array.from({length: 20}, () => [true, false, true, undefined, false]).flat());
    controller.abort(new Error("stop small caps retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop small caps retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});


it("measures wrapped small caps with the existing spacing and decoration renderer", async () => {
  const text = "aBc deF ".repeat(24).trim();
  const properties = 'fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" fo:letter-spacing="0.5pt" style:text-underline-style="solid" style:text-scale="125%"';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties ${properties}/></style:default-style>`;
  const styles = defaults + style("On", "paragraph", 'fo:font-variant="small-caps"') + style("Small", "text", 'fo:font-size="14.4pt"');
  const small = await convert(document(`<text:p text:style-name="On">${text}</text:p>`, styles));
  const expected = await convert(document(`<text:p>${[...text].map(c => c === c.toUpperCase() ? c : `<text:span text:style-name="Small">${c.toUpperCase()}</text:span>`).join("")}</text:p>`, styles));
  const actualPage = small.getPage(0).evaluateDisplayList(), expectedPage = expected.getPage(0).evaluateDisplayList();
  assert.ok(new Set(actualPage.glyphs.map(g => g.baselineY)).size > 1);
  assert.deepEqual(actualPage.glyphs, expectedPage.glyphs);
  assert.ok(actualPage.paths.length > 0);
  const control = (await convert(document('<text:p>ABC</text:p>', styles))).getPage(0).evaluateDisplayList();
  const underline = control.paths[0]!, start = underline.segments[0]!;
  assert.equal(start.kind, "move");
  const offset = start.kind === "move" ? control.glyphs[0]!.baselineY - start.y : 0;
  for (const path of actualPage.paths) {
    assert.equal(path.strokeWidth, underline.strokeWidth, "small caps keep the original underline thickness");
    assert.deepEqual(path.strokeColor, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
    const first = path.segments[0]!;
    assert.equal(first.kind, "move");
    if (first.kind === "move") assert.ok(actualPage.glyphs.some(g => Math.abs(g.baselineY - first.y - offset) < 0.001));
  }
});

for (const route of [runSofficeCliSync, runSofficeCli]) it(`preserves original small-cap text in text exports (${route.name})`, async () => {
  const input = document('<text:p text:style-name="On">aBc éß deF</text:p>', style("On", "paragraph", 'fo:font-variant="small-caps"'));
  const files = new Map([["/input.odt", input]]);
  const result = await route(["--convert-to", "txt", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.txt")).includes("aBc éß deF"));
  assert.deepEqual(files.get("/input.odt"), input);
});

// Recorded LibreOffice WASM 2.7.2: Turkish small caps are İZMİR ISTANBUL;
// absent/English language gives IZMIR ISTANBUL, with lowercase letters at 80%.
for (const route of ["command", "sync"] as const)
for (const smallCaps of [true, false])
for (const language of ["absent", "english", "turkish", "inherited", "span", "reset"] as const)
it(`honors ${language} language for ODT small caps=${smallCaps} (${route})`, async () => {
  const turkish = 'fo:language="tr" fo:country="TR"', english = 'fo:language="en" fo:country="US"';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="11pt" fo:color="#000000" fo:font-variant="${smallCaps ? "small-caps" : "normal"}"/></style:default-style>`;
  const styles = defaults + style("Base", "paragraph", turkish);
  const automatic = style("Paragraph", "paragraph", language === "turkish" || language === "reset" ? turkish : language === "english" || language === "span" ? english : "", language === "inherited" ? "Base" : "") +
    style("Span", "text", language === "span" ? turkish : english);
  const text = "izmir ISTANBUL";
  const body = `<text:p text:style-name="Paragraph">${language === "span" || language === "reset" ? `<text:span text:style-name="Span">${text}</text:span>` : text}</text:p>`;
  const glyphs = (await convert(document(body, styles, automatic), route)).getPage(0).evaluateDisplayList().glyphs;
  const turkishCase = ["turkish", "inherited", "span"].includes(language);
  assert.equal(glyphs.map(g => g.unicode).join(""), smallCaps ? turkishCase ? "İZMİR ISTANBUL" : "IZMIR ISTANBUL" : text);
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.fontSize - (smallCaps && index < 5 ? 8.8 : 11)) < 0.001);
    assert.ok(["Helvetica", "LiberationSans"].includes(glyph.fontName));
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.equal(glyph.baselineY, glyphs[0]!.baselineY);
  }
});

for (const route of ["command", "sync"] as const)
it(`restores Turkish small caps after nested English spans and expansions (${route})`, async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:language="tr" fo:country="TR" fo:font-size="11pt" fo:font-variant="small-caps"/></style:default-style>';
  const styles = defaults + style("English", "text", 'fo:language="en" fo:country="US"') +
    style("Turkish", "text", 'fo:language="tr"') + style("Child", "text", "", "Turkish") +
    style("Tail", "text", 'fo:font-variant="normal" fo:font-size="12pt" fo:color="#A33466"');
  const body = '<text:p>iﬃ<text:span text:style-name="English">i<text:span text:style-name="Child">i<text:span>i</text:span></text:span>i</text:span>i<text:span text:style-name="Tail"> tail</text:span></text:p><text:p>i</text:p>';
  const actual = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "İFFIIİİIİ tailİ");
  assert.ok(actual.slice(0, 9).every(g => Math.abs(g.fontSize - 8.8) < 0.001));
  const tail = actual.slice(-5, -1);
  const plain = (await convert(document('<text:p><text:span text:style-name="Tail">tail</text:span></text:p>', styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tail.map(g => [g.fontSize, g.fontName, g.color]), plain.map(g => [g.fontSize, g.fontName, g.color]));
});
