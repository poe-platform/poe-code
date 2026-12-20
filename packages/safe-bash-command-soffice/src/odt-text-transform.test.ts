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
// Recorded LibreOffice WASM 2.7.2 paints and extracts ABC DEF / abc def / ABc DeF at the authored size.
for (const transform of ["uppercase", "lowercase", "capitalize"] as const) {
for (const route of ["command", "sync"] as const)
for (const family of route === "command" ? ["Arial", "Times New Roman", "Courier New"] : ["Arial"])
it(`imports ${transform} from direct, inherited and span styles (${route}, ${family})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const on = `fo:text-transform="${transform}"`, off = 'fo:text-transform="none"';
  const input = document('<text:p>aBc deF</text:p><text:p text:style-name="Direct">aBc deF</text:p><text:p text:style-name="Child">aBc deF</text:p><text:p><text:span text:style-name="Span">aBc deF</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">aBc deF</text:span></text:p><text:p text:style-name="Off">aBc deF</text:p>',
    defaults + style("Base", "paragraph", on), style("Direct", "paragraph", on) + style("Child", "paragraph", "", "Base") + style("Span", "text", on) + style("Reset", "text", off) + style("Off", "paragraph", off, "Base"));
  const glyphs = (await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.length, 42);
  for (let line = 0; line < 6; line++) {
    const active = line > 0 && line < 4, row = glyphs.slice(line * 7, line * 7 + 7);
    assert.equal(row.map(g => g.unicode).join(""), active ? (transform === "uppercase" ? "ABC DEF" : transform === "lowercase" ? "abc def" : "ABc DeF") : "aBc deF");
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

if (transform !== "capitalize")
for (const route of ["command", "sync", "async", "file"] as const)
it(`restores ${transform} across nested spans and Unicode word boundaries (${route})`, async () => {
  const token = transform === "uppercase" ? "éß aB-" : "Éß AB-", on = `fo:text-transform="${transform}"`, off = 'fo:text-transform="none"';
  const styles = style("On", "paragraph", on) + style("Span", "text", on) + style("Child", "text", "", "Span") + style("Reset", "text", off);
  const body = `<text:p text:style-name="On">${token}<text:span text:style-name="Reset">${token}<text:span text:style-name="Child">${token}<text:span>${token}</text:span></text:span>${token}</text:span>${token}</text:p><text:p>${token}</text:p>`;
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles.replaceAll(on, off)), route)).getPage(0).evaluateDisplayList().glyphs;
  const active = [true, false, true, true, false, true, false];
  assert.equal(glyphs.map(g => g.unicode).join(""), active.map(value => value ? (transform === "uppercase" ? "Éẞ AB-" : "éß ab-") : token).join(""));
  for (const [index, glyph] of glyphs.entries()) {
    assert.ok(Math.abs(glyph.fontSize - plain[index]!.fontSize) < 0.001);
    // Uppercase sharp-s uses the existing embedded fallback font.
    assert.ok([plain[index]!.fontName, "LiberationSans"].includes(glyph.fontName));
    assert.deepEqual(glyph.color, plain[index]!.color);
  }
  assert.deepEqual(glyphs.slice(-token.length).map(g => g.matrix), plain.slice(-token.length).map(g => g.matrix));
});
if (transform !== "capitalize")
for (const route of ["command", "sync"] as const)
it(`overrides ${transform} with the opposite case and restores nested resets (${route})`, async () => {
  const other = transform === "uppercase" ? "lowercase" : "uppercase";
  const styles = style("Outer", "paragraph", `fo:text-transform="${transform}"`) +
    style("Inner", "text", `fo:text-transform="${other}"`) + style("Reset", "text", 'fo:text-transform="none"');
  const body = '<text:p text:style-name="Outer">aBc<text:span text:style-name="Inner">aBc<text:span text:style-name="Reset">aBc</text:span>aBc</text:span>aBc</text:p>';
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), transform === "uppercase" ? "ABCabcaBcabcABC" : "abcABCaBcABCabc");
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves ${transform} source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", `fo:language="tr" fo:country="TR" fo:text-transform="${transform}"`)), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error(`cancel ${transform} conversion`);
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

it(`retains ${transform} defaults and resets with one storage cache page`, async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const definitions = `<style:default-style style:family="paragraph"><style:text-properties fo:text-transform="${transform}"/></style:default-style>` +
    style("On", "paragraph", `fo:text-transform="${transform}"`) + style("Off", "paragraph", 'fo:text-transform="none"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'fo:text-transform="none"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).textTransform);
    assert.deepEqual(actual, Array.from({length: 20}, () => [transform, "none", transform, undefined, "none"]).flat());
    controller.abort(new Error(`stop ${transform} retention`));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: `stop ${transform} retention`});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});


if (transform !== "capitalize")
for (const route of ["command", "sync"] as const)
it(`wraps Unicode ${transform} expansions without moving adjacent styles (${route})`, async () => {
  const text = (transform === "uppercase" ? "aﬃéß deF " : "AİÉẞ DEF ").repeat(16).trim();
  const properties = 'fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3" fo:letter-spacing="0.5pt" style:text-underline-style="solid" style:text-scale="125%"';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties ${properties}/></style:default-style>`;
  const styles = defaults + style("On", "text", `fo:text-transform="${transform}"`) + style("Plain", "text", 'fo:text-transform="none"') + style("Tail", "text", 'fo:font-size="12pt" fo:color="#A33466"');
  const body = (value: string, name: string) => `<text:p>Before <text:span text:style-name="${name}">${value}</text:span><text:span text:style-name="Tail"> tail</text:span></text:p>`;
  const actual = (await convert(document(body(text, "On"), styles), route)).getPage(0).evaluateDisplayList();
  const expected = (await convert(document(body(transform === "uppercase" ? "AFFIÉẞ DEF ".repeat(16).trim() : "aİéß def ".repeat(16).trim(), "Plain"), styles), route)).getPage(0).evaluateDisplayList();
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 1);
  assert.deepEqual(actual.glyphs, expected.glyphs);
  assert.deepEqual(actual.paths, expected.paths);
});

for (const route of [runSofficeCliSync, runSofficeCli]) it(`preserves original ${transform} text in text exports (${route.name})`, async () => {
  const input = document('<text:p text:style-name="On">aBc éß deF</text:p>', style("On", "paragraph", `fo:text-transform="${transform}"`));
  const files = new Map([["/input.odt", input]]);
  const result = await route(["--convert-to", "txt", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.txt")).includes("aBc éß deF"));
  assert.deepEqual(files.get("/input.odt"), input);
});

}

// Recorded LibreOffice WASM 2.7.2 preserves precomposed İ under absent/English
// lowercase formatting; an authored i + combining dot remains decomposed.
for (const route of ["command", "sync"] as const)
for (const language of ["absent", "english", "turkish"] as const)
it(`preserves dotted I lowercase glyphs and adjacent styles (${language}, ${route})`, async () => {
  const properties = 'fo:font-family="Arial" fo:font-size="11pt" style:text-scale="100%"' + (language === "english" ? ' fo:language="en" fo:country="US"' : language === "turkish" ? ' fo:language="tr" fo:country="TR"' : "");
  const styles = style("On", "text", `${properties} fo:text-transform="lowercase"`) + style("Plain", "text", properties) + style("Tail", "text", 'fo:font-size="12pt" fo:color="#A33466"');
  const body = (text: string, name: string) => `<text:p><text:span text:style-name="${name}">${text}</text:span><text:span text:style-name="Tail"> TAIL</text:span></text:p>`;
  const text = "İ AİZ I İ I i̇ İΣ";
  const expected = language === "turkish" ? "i aiz ı i ı i̇ iς" : "İ aİz i İ i i̇ İς";
  const actual = (await convert(document(body(text, "On"), styles), route)).getPage(0).evaluateDisplayList();
  const plain = (await convert(document(body(expected, "Plain"), styles), route)).getPage(0).evaluateDisplayList();
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), expected + " TAIL");
  assert.deepEqual(actual.glyphs, plain.glyphs);
  assert.deepEqual(actual.paths, plain.paths);
});

for (const turkishCase of [false, true])
it(`keeps lowercase word context and UTF-8 offsets across storage chunks (Turkish: ${turkishCase})`, async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = (turkishCase ? "I" : "A").repeat(16382) + "ΣΑ " + "A".repeat(16379) + "Σ " + "İΣ İÉẞ " + "AΣ" + "\u0301".repeat(16384) + "A ΟΣ Σ";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("On", "text", `fo:text-transform="lowercase"${turkishCase ? ' fo:language="tr" fo:country="TR"' : ""}`)}</styles><text:p><text:span text:style-name="On">${text}</text:span>TAIL</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const decoder = new TextDecoder(); let actual = "";
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    actual += decoder.decode();
    assert.equal(actual, (turkishCase ? "ı" : "a").repeat(16382) + "σα " + "a".repeat(16379) + "ς " + (turkishCase ? "iς iéß " : "İς İéß ") + "aσ" + "\u0301".repeat(16384) + "a ος σTAIL");
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const route of ["command", "sync", "async", "file"] as const)
it(`keeps capitalize context through nested styles and unchanged text (${route})`, async () => {
  const styles = style("On", "paragraph", 'fo:text-transform="capitalize"') +
    style("Span", "text", 'fo:text-transform="capitalize"') + style("Child", "text", "", "Span") +
    style("Reset", "text", 'fo:text-transform="none"');
  const body = '<text:p text:style-name="On">a<text:span>bC</text:span>d <text:span text:style-name="Reset">eF <text:span text:style-name="Child">gH<text:span>iJ</text:span></text:span> kL</text:span>mN oP</text:p><text:p>x<text:span text:style-name="Span">yZ éß a-b c.d 2ef</text:span> tail</text:p>';
  const pdf = await convert(document(body, styles), route);
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "AbCd eF GHiJ kLmN OPxyZ Éß A-b C.d 2ef tail");
});

for (const route of ["command", "sync"] as const)
it(`wraps capitalize expansions without moving adjacent styles (${route})`, async () => {
  const styles = style("On", "text", 'fo:text-transform="capitalize" style:text-scale="100%"') + style("Plain", "text", 'style:text-scale="100%"') + style("Tail", "text", 'fo:font-size="12pt" fo:color="#A33466"');
  const body = (value: string, name: string) => `<text:p>Before <text:span text:style-name="${name}">${value}</text:span><text:span text:style-name="Tail"> tail</text:span></text:p>`;
  const actual = (await convert(document(body("ﬃéß aBc ".repeat(24), "On"), styles), route)).getPage(0).evaluateDisplayList();
  const expected = (await convert(document(body("FFIéß ABc ".repeat(24), "Plain"), styles), route)).getPage(0).evaluateDisplayList();
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 1);
  assert.deepEqual(actual.glyphs, expected.glyphs);
});

for (const turkishCase of [false, true])
it(`keeps capitalize context and UTF-8 offsets across bounded storage chunks (Turkish: ${turkishCase})`, async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "i".repeat(16383) + "éb " + "i".repeat(16380) + " ﬃé i\u0301F";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("On", "paragraph", `fo:text-transform="capitalize"${turkishCase ? ' fo:language="tr" fo:country="TR"' : ""}`)}</styles><text:p text:style-name="On">${text}<text:span>dE</text:span><text:tab/>fG<text:s text:c="2"/>hI</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const decoder = new TextDecoder(); let actual = "";
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    actual += decoder.decode();
    const initial = turkishCase ? "İ" : "I";
    assert.equal(actual, initial + "i".repeat(16382) + "éb " + initial + "i".repeat(16379) + " FFIé " + initial + "\u0301FdE\tFG  HI");
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

// Recorded LibreOffice WASM 2.7.2: Turkish uppercase is İZMİR ISTANBUL;
// Turkish lowercase is izmir ıstanbul; absent/English gives izmir istanbul.
// Absent/English uppercase gives IZMIR ISTANBUL. Turkish capitalize gives İzmir
// ISTANBUL; absent/English gives Izmir ISTANBUL. Untransformed ASCII is unchanged.
for (const route of ["command", "sync"] as const)
for (const transform of ["uppercase", "lowercase", "capitalize", "none"] as const)
for (const language of ["absent", "english", "turkish", "inherited", "span", "reset"] as const)
it(`honors ${language} language for ODT ${transform} (${route})`, async () => {
  const turkish = 'fo:language="tr" fo:country="TR"', english = 'fo:language="en" fo:country="US"';
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="11pt" fo:color="#000000" fo:text-transform="${transform}"/></style:default-style>`;
  const styles = defaults + style("Base", "paragraph", turkish);
  const automatic = style("Paragraph", "paragraph", language === "turkish" || language === "reset" ? turkish : language === "english" || language === "span" ? english : "", language === "inherited" ? "Base" : "") +
    style("Span", "text", language === "span" ? turkish : english);
  const text = "izmir ISTANBUL";
  const body = `<text:p text:style-name="Paragraph">${language === "span" || language === "reset" ? `<text:span text:style-name="Span">${text}</text:span>` : text}</text:p>`;
  const glyphs = (await convert(document(body, styles, automatic), route)).getPage(0).evaluateDisplayList().glyphs;
  const turkishCase = ["turkish", "inherited", "span"].includes(language);
  const expected = transform === "none" ? text : transform === "capitalize" ? (turkishCase ? "İzmir ISTANBUL" : "Izmir ISTANBUL") : transform === "lowercase" ? (turkishCase ? "izmir ıstanbul" : "izmir istanbul") : turkishCase ? "İZMİR ISTANBUL" : "IZMIR ISTANBUL";
  assert.equal(glyphs.map(g => g.unicode).join(""), expected);
  assert.ok(glyphs.every(g => g.fontSize === 11), JSON.stringify(glyphs.map(g => [g.unicode, g.fontSize, g.fontName])));
  assert.ok(glyphs.every(g => ["Helvetica", "LiberationSans"].includes(g.fontName)), JSON.stringify(glyphs.map(g => [g.unicode, g.fontName])));
});

for (const route of ["command", "sync"] as const)
it(`restores Turkish uppercase defaults after nested English spans (${route})`, async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:language="tr" fo:country="TR" fo:text-transform="uppercase"/></style:default-style>';
  const styles = defaults + style("English", "text", 'fo:language="en" fo:country="US"') +
    style("Turkish", "text", 'fo:language="tr"') + style("Child", "text", "", "Turkish") +
    style("Tail", "text", 'fo:text-transform="none" fo:font-size="12pt" fo:color="#A33466"');
  const body = '<text:p>iﬃ<text:span text:style-name="English">i<text:span text:style-name="Child">i<text:span>i</text:span></text:span>i</text:span>i<text:span text:style-name="Tail"> tail</text:span></text:p><text:p>i</text:p>';
  const actual = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "İFFIIİİIİ tailİ");
  const tail = actual.slice(-6, -1);
  const plain = (await convert(document('<text:p><text:span text:style-name="Tail">tail</text:span></text:p>', styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tail.slice(1).map(g => [g.fontSize, g.fontName, g.color]), plain.map(g => [g.fontSize, g.fontName, g.color]));
});

it("keeps Turkish uppercase UTF-8 offsets across bounded storage chunks", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { SpanMap } = await import("./retained-office-xml.js");
  const { RetainedOfficeBlocks } = await import("./retained-office-blocks.js");
  const { retainOdtBlocks } = await import("./retained-odt-blocks.js");
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const text = "i".repeat(16383) + "ﬃi I ";
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${style("On", "paragraph", 'fo:text-transform="uppercase" fo:language="tr"')}${style("English", "text", 'fo:language="en"')}</styles><text:p text:style-name="On">${text}<text:span text:style-name="English">izmir</text:span>i</text:p></office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const blocks = new RetainedOfficeBlocks(storage, signal);
    await retainOdtBlocks(xml, storage, signal, blocks, new SpanMap(storage, signal));
    const decoder = new TextDecoder(); let actual = "";
    for await (const bytes of blocks.streamBlock(blocks.snapshot(), 0)) actual += decoder.decode(bytes, {stream: true});
    actual += decoder.decode();
    assert.equal(actual, "İ".repeat(16383) + "FFIİ I IZMIRİ");
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const route of ["command", "sync"] as const)
it(`restores Turkish lowercase defaults after nested English spans (${route})`, async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:language="tr" fo:country="TR" fo:text-transform="lowercase"/></style:default-style>';
  const styles = defaults + style("English", "text", 'fo:language="en" fo:country="US"') +
    style("Turkish", "text", 'fo:language="tr"') + style("Child", "text", "", "Turkish") +
    style("Tail", "text", 'fo:text-transform="none" fo:font-size="12pt" fo:color="#A33466"');
  const body = '<text:p>I<text:span text:style-name="English">I<text:span text:style-name="Child">I<text:span>I</text:span></text:span>I</text:span>I<text:span text:style-name="Tail"> TAIL</text:span></text:p><text:p>I</text:p>';
  const actual = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "ıiııiı TAILı");
  const tail = actual.slice(-5, -1);
  const plain = (await convert(document('<text:p><text:span text:style-name="Tail">TAIL</text:span></text:p>', styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tail.map(g => [g.fontSize, g.fontName, g.color]), plain.map(g => [g.fontSize, g.fontName, g.color]));
});

for (const route of ["command", "sync"] as const)
it(`restores Turkish capitalize defaults and word context after nested English spans (${route})`, async () => {
  const defaults = '<style:default-style style:family="paragraph"><style:text-properties fo:language="tr" fo:country="TR" fo:text-transform="capitalize"/></style:default-style>';
  const styles = defaults + style("English", "text", 'fo:language="en" fo:country="US"') +
    style("Turkish", "text", 'fo:language="tr"') + style("Child", "text", "", "Turkish") +
    style("Tail", "text", 'fo:text-transform="none" fo:font-size="12pt" fo:color="#A33466"');
  const body = '<text:p>i<text:span text:style-name="English">i i<text:span text:style-name="Child">i i<text:span>i</text:span></text:span>i i</text:span>i i ﬃ<text:span text:style-name="Tail"> tail</text:span></text:p><text:p>i</text:p>';
  const actual = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "İi Ii İii Ii İ FFI tailİ");
  const tail = actual.slice(-5, -1);
  const plain = (await convert(document('<text:p><text:span text:style-name="Tail">tail</text:span></text:p>', styles), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(tail.map(g => [g.fontSize, g.fontName, g.color]), plain.map(g => [g.fontSize, g.fontName, g.color]));
});
