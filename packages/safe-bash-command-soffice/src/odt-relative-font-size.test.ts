import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.getPageCount(), 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2: named paragraph percentages resolve to
// 27pt / 13.5pt; automatic paragraph and text styles stay at the 18pt base.
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const percent of [150, 75])
it(`resolves named ${percent}% sizes and preserves automatic controls (${family})`, async () => {
  const properties = `fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3"`;
  const named = (size: string) => style("Base", "paragraph", properties) + style("Derived", "paragraph", `fo:font-size="${size}"`, "Base") + style("Intermediate", "paragraph", "", "Derived");
  const automatic = style("Plain", "paragraph", "", "Base") + style("Direct", "paragraph", `fo:font-size="${percent}%"`, "Base") +
    style("Inherited", "paragraph", "", "Derived") + style("Child", "paragraph", "", "Intermediate") +
    style("Span", "text", `fo:font-size="${percent}%"`) + style("Reset", "text", 'fo:font-size="18pt"') +
    style("Absolute", "paragraph", 'fo:font-size="18pt"', "Base") + style("Off", "paragraph", 'fo:font-size="18pt"', "Derived");
  const body = '<text:p text:style-name="Plain">Abc Def</text:p><text:p text:style-name="Direct">Abc Def</text:p><text:p text:style-name="Inherited">Abc Def</text:p><text:p text:style-name="Child">Abc Def</text:p><text:p text:style-name="Plain"><text:span text:style-name="Span">Abc Def</text:span></text:p><text:p text:style-name="Inherited"><text:span text:style-name="Reset">Abc Def</text:span></text:p><text:p text:style-name="Absolute">Abc Def</text:p><text:p text:style-name="Off">Abc Def</text:p>';
  const actual = await convert(document(body, named(`${percent}%`), automatic));
  const absolute = await convert(document(body, named(`${18 * percent / 100}pt`), automatic));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Abc Def".repeat(8));
  const lines = [...new Set(actual.glyphs.map(g => g.baselineY))].map(y => actual.glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 8);
  for (const [index, glyphs] of lines.entries()) for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, index === 2 || index === 3 ? 18 * percent / 100 : 18, `paragraph ${index}`);
    assert.equal(glyph.fontName, actual.glyphs[0]!.fontName);
    assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
  }
  assert.deepEqual(actual.glyphs, absolute.glyphs, "metrics and painting match the resolved absolute size");
});

for (const percent of [150, 75]) it(`wraps named ${percent}% sizes with the resolved line height`, async () => {
  const body = `<text:p text:style-name="Child">${"Abc Def ".repeat(24)}</text:p><text:p text:style-name="Base">Next</text:p>`;
  const named = (size: string) => style("Base", "paragraph", 'fo:font-family="Arial" fo:font-size="18pt"') + style("Derived", "paragraph", `fo:font-size="${size}"`, "Base");
  const automatic = style("Child", "paragraph", "", "Derived");
  const actual = await convert(document(body, named(`${percent}%`), automatic));
  const absolute = await convert(document(body, named(`${18 * percent / 100}pt`), automatic));
  assert.ok(new Set(actual.glyphs.map(g => g.baselineY)).size > 2);
  assert.deepEqual(actual.glyphs, absolute.glyphs);
});

it("resolves percentages with one cache page, preserving container identity, defaults and cycle guards", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const named = '<style:default-style style:family="paragraph"><style:text-properties fo:font-size="18pt"/></style:default-style>' +
    style("Derived", "paragraph", 'fo:font-size="150%"') + style("Child", "paragraph", "", "Derived") +
    style("Reset", "paragraph", 'fo:font-size="12pt"', "Derived") + style("Span", "text", 'fo:font-size="150%"') +
    style("Cycle", "paragraph", 'fo:font-size="150%"', "Cycle");
  const automatic = style("Auto", "paragraph", 'fo:font-size="150%"');
  const body = '<text:p text:style-name="Derived"/><text:p text:style-name="Child"/><text:p text:style-name="Reset"/><text:p text:style-name="Auto"/><text:p/><text:span text:style-name="Span"/>';
  const xml = await openRetainedXml(toByteSource(`<office:document-styles ${namespaces}><office:styles>${named}</office:styles><office:automatic-styles>${automatic}</office:automatic-styles>${body}<text:h text:style-name="Cycle"/></office:document-styles>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal); await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), sizes = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true)) {
      const family = await indexed.name(element.name) === "p" ? "paragraph" : "text";
      sizes.push((await resolve(element, family, family === "text" ? {size: 18, bold: undefined, italic: undefined} : undefined)).size);
    }
    assert.deepEqual(sizes, [27, 27, 12, 18, 18, 18]);
    for await (const element of indexed.elements(0, indexed.count, ["h"], true))
      await assert.rejects(resolve(element, "paragraph"), {message: "Invalid ODT font style inheritance cycle"});
    controller.abort(new Error("stop relative size retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop relative size retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const failure of ["output", "cancel"] as const) it(`preserves relative-size input, existing output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Derived">Abc Def</text:p>', style("Base", "paragraph", 'fo:font-size="18pt"') + style("Derived", "paragraph", 'fo:font-size="150%"', "Base"));
  const previous = encode("previous PDF"), reason = new Error("cancel relative font sizing");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
