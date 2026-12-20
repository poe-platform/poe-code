import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const decorations = {
  none: 'style:text-underline-style="none"',
  single: 'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="auto"',
  double: 'style:text-underline-style="solid" style:text-underline-type="double" style:text-underline-width="auto"',
  bold: 'style:text-underline-style="solid" style:text-underline-type="single" style:text-underline-width="bold"'
};
function document(family: string, parent: keyof typeof decorations, declaration: "type-only" | "style-none" | "complete") {
  let styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" fo:color="#3466A3" style:text-underline-color="#D02030"/></style:default-style>` +
    style("Parent", "paragraph", decorations[parent]) + style("Outer", "text", decorations[parent]);
  let automatic = "", body = '<text:p text:style-name="Parent">A</text:p>';
  for (const type of ["single", "double", "none"] as const) {
    // Recorded LibreOffice WASM ODT reexports resolve type-only single/double
    // locally to solid single/double, before inheriting the parent's decoration.
    const properties = declaration === "complete" ? decorations[type]
      : `${declaration === "style-none" ? 'style:text-underline-style="none" style:text-underline-width="auto" ' : ""}style:text-underline-type="${type}"`;
    styles += style(type, "paragraph", properties, "Parent") + style(`${type}Span`, "text", properties, "Outer");
    automatic += style(`${type}Direct`, "paragraph", properties) + style(`${type}Child`, "paragraph", "", type) + style(`${type}Nested`, "text", properties);
    body += `<text:p text:style-name="${type}Direct">B</text:p><text:p text:style-name="${type}Child">B</text:p>` +
      `<text:p text:style-name="Parent"><text:span text:style-name="${type}Span">B</text:span></text:p>` +
      `<text:p><text:span text:style-name="Outer">A<text:span text:style-name="${type}Nested">B</text:span>C</text:span></text:p>`;
  }
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice();
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  return pdf.getPage(0).evaluateDisplayList();
}

for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const parent of ["none", "single", "double", "bold"] as const)
for (const declaration of ["type-only", "style-none"] as const)
it(`resolves ODT ${declaration} underline types before ${parent} inheritance (${family}, ${route})`, async () => {
  const actual = await convert(document(family, parent, declaration), route);
  const complete = await convert(document(family, parent, "complete"), route);
  assert.deepEqual(actual.glyphs, complete.glyphs, "effective declarations preserve text, font, size, color and baselines");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "A" + "BBBABC".repeat(3));
  assert.deepEqual(actual.paths, complete.paths, "effective declarations match complete local declarations, including nested A/C restoration and underline color");
  for (const [index, glyph] of actual.glyphs.entries()) {
    const type = glyph.unicode === "B" ? ["single", "double", "none"][Math.floor((index - 1) / 6)] : parent;
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY && start.y > glyph.baselineY - 5;
    });
    assert.equal(strokes.length, type === "none" ? 0 : type === "double" ? 2 : 1, `${glyph.unicode}: ${type}`);
  }
});

// Actual LibreOffice WASM reexports normalize local none+single/none+double
// to solid single/double, regardless of XML attribute order. A missing type
// leaves style=none off; a missing declaration must remain inheritable.
it("retains local underline combinations and explicit off states in bounded storage", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const cases: [string, boolean | number | undefined][] = [["", undefined],
    ['style:text-underline-style="none"', false],
    ['style:text-underline-style="none" style:text-underline-width="auto"', false],
    ['style:text-underline-style="none" style:text-underline-type="none" style:text-underline-width="auto"', false]];
  for (const type of ["single", "double"]) {
    const attributes = ['style:text-underline-style="none"', `style:text-underline-type="${type}"`, 'style:text-underline-width="auto"'];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      cases.push([order.map(index => attributes[index]).join(" "), type === "double" ? 2 : true]);
    }
  }
  const { odtPdfBlocks } = await import("./odt-blocks.js");
  const content = encode(`<office:document-content ${namespaces}><office:automatic-styles>${cases.map(([properties], index) => style(`T${index}`, "text", properties)).join("")}</office:automatic-styles><office:body><office:text>${cases.map((_, index) => `<text:p><text:span text:style-name="T${index}">A</text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`);
  assert.deepEqual(odtPdfBlocks(content, new Map()).map(block => block.styles?.[0]?.underline),
    cases.map(([, expected]) => expected === true ? 1 : expected === false ? 0 : expected));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${cases.map(([properties], index) => style(`T${index}`, "text", properties)).join("")}</styles>${cases.map((_, index) => `<text:span text:style-name="T${index}">A</text:span>`).join("")}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["span"], true)) actual.push((await resolve(element, "text")).underline);
    assert.deepEqual(actual, cases.map(([, expected]) => expected));
    controller.abort(new Error("stop local underline retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop local underline retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const type of ["single", "double"])
it(`keeps presentation style=none outside Writer underline resolution (${type})`, async () => {
  const { odtPdfBlocks } = await import("./odt-blocks.js");
  const content = encode(`<office:document-content ${namespaces}><office:automatic-styles>${style("Parent", "paragraph", decorations.single)}${style("Local", "text", `style:text-underline-style="none" style:text-underline-type="${type}" style:text-underline-width="auto"`)}</office:automatic-styles><office:body><office:presentation><draw:page><text:p text:style-name="Parent">A<text:span text:style-name="Local">B</text:span>C</text:p></draw:page></office:presentation></office:body></office:document-content>`);
  const [block] = odtPdfBlocks(content, new Map());
  assert.equal(block?.text, "ABC");
  assert.deepEqual(block?.styles?.map(run => run.underline), [1, 0, 1]);
});
