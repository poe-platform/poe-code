import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
function document(selection = "default", footer = "FOOTER preserved", rows = 1) {
  const selected = selection !== "default";
  return createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>${selected ? `<style:style style:name="Body" style:family="paragraph" ${selection === "inherited" ? 'style:parent-style-name="Parent"' : 'style:master-page-name="Selected"'}/>` : ""}</office:automatic-styles><office:body><office:text>${Array.from({length: rows}, (_, i) => `<text:p${selected ? ' text:style-name="Body"' : ""}>P${i}</text:p>`).join("")}</office:text></office:body></office:document-content>`),
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:master-styles><style:master-page style:name="Default"><style:footer><text:p>${selected ? "WRONG FOOTER" : footer}</text:p></style:footer></style:master-page><style:master-page style:name="Selected">${footer ? `<style:footer><text:p>${footer}</text:p></style:footer>` : ""}</style:master-page></office:master-styles></office:document-styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  if (previous) await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
}

for (const route of ["command", "file"] as const) {
  it(`moves the attached footer with the page bottom margin (${route})`, async () => {
    const pages = [];
    for (const name of ["odt-footer-arial11", "odt-footer-bottom108"]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-bottom-margin/${name}.odt`, import.meta.url)));
      const {result, diagnostic, output} = await convert(input, route);
      assert.equal(result.exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(output);
      assert.equal(pdf.pageCount, 1);
      assert.equal(pdf.getPage(0).width, 612);
      assert.equal(pdf.getPage(0).height, 792);
      pages.push(pdf.extractPages()[0]!.blocks.flatMap(block => block.lines));
    }
    for (const coordinate of [1, 3]) assert.ok(Math.abs(pages[1]!.find(line => line.text === "FOOTER marker")!.bbox[coordinate]! - pages[0]!.find(line => line.text === "FOOTER marker")!.bbox[coordinate]! - 54) < 0.001);
    assert.deepEqual(pages[0]!.filter(line => line.text !== "FOOTER marker"), pages[1]!.filter(line => line.text !== "FOOTER marker"));
  });

  for (const footer of ["", "<style:footer><text:p>FOOTER<text:line-break/>Second<text:line-break/>Third</text:p></style:footer>"]) it(`anchors the selected multiline or absent footer to the bottom margin (${route}, ${!!footer})`, async () => {
    const pages = [];
    for (const bottom of [54, 108]) {
      const entries = Object.fromEntries(readZipArchiveEntries(document("inherited")));
      entries["styles.xml"] = new TextEncoder().encode(`<office:document-styles ${namespaces} xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Selected"/></office:styles><office:automatic-styles><style:page-layout style:name="Wrong"><style:page-layout-properties fo:margin-bottom="200pt"/></style:page-layout><style:page-layout style:name="Layout"><style:page-layout-properties fo:margin-bottom="${bottom}pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Wrong"/><style:master-page style:name="Selected" style:page-layout-name="Layout">${footer}</style:master-page></office:master-styles></office:document-styles>`);
      const {result, diagnostic, output} = await convert(createStoredZipArchive(entries), route);
      assert.equal(result.exitCode, 0, diagnostic);
      pages.push(PdfDocument.load(output).extractPages()[0]!.blocks.flatMap(block => block.lines));
    }
    assert.deepEqual(pages[0]!.find(line => line.text === "P0"), pages[1]!.find(line => line.text === "P0"));
    if (footer) for (const text of ["FOOTER", "Second", "Third"]) assert.ok(Math.abs(pages[1]!.find(line => line.text === text)!.bbox[1] - pages[0]!.find(line => line.text === text)!.bbox[1] - 54) < 1e-10);
    else assert.deepEqual(pages[0], pages[1]);
  });

  for (const bold of [false, true]) it(`preserves the supplied footer weight (${bold ? "bold" : "normal"}, ${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-${bold ? "bold" : "arial"}11.odt`, import.meta.url)));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const footer = glyphs.filter(glyph => glyph.baselineY < 72), body = glyphs.filter(glyph => glyph.baselineY >= 72);
    assert.equal(footer.map(glyph => glyph.unicode).join(""), "FOOTER marker");
    assert.ok(footer.every(glyph => glyph.fontName === (bold ? "LiberationSans-Bold" : "LiberationSans")));
    assert.equal(body.map(glyph => glyph.unicode).join(""), "BODY marker");
    assert.ok(body.every(glyph => glyph.fontName === "LiberationSans"));
  });

  for (const defaultBold of [false, true]) it(`resolves footer paragraph inheritance and nested bold/plain spans (default ${defaultBold}, ${route})`, async () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const ns = `${namespaces} xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`;
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
        <style:default-style style:family="paragraph"><style:text-properties fo:font-weight="${defaultBold ? "bold" : "normal"}"/></style:default-style>
        <style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:style>
        <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>
        <style:style style:name="Plain" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties fo:font-weight="normal"/></style:style>
        <style:style style:name="Normal" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style>
        <style:style style:name="Strong" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
        <style:style style:name="Inherited" style:family="text" style:parent-style-name="Strong"/>
      </office:styles><office:master-styles><style:master-page style:name="Standard"><style:footer>
        <text:p text:style-name="Child">A<text:span>B</text:span><text:span text:style-name="Normal">C<text:span text:style-name="Inherited">D</text:span>E</text:span>F<text:span text:style-name="Normal"/>G</text:p>
        <text:p text:style-name="Plain">H<text:span text:style-name="Strong">I<text:tab/>J<text:s/>K<text:line-break/>L</text:span>M</text:p>
        <text:p>N<text:span text:style-name="Normal">O</text:span>P</text:p>
      </style:footer></style:master-page></office:master-styles></office:document-styles>`)
    });
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const body = glyphs.filter(glyph => glyph.baselineY >= 150), footer = glyphs.filter(glyph => glyph.baselineY < 150);
    assert.equal(body.map(glyph => glyph.unicode).join(""), "BODY");
    assert.ok(body.every(glyph => glyph.fontName === (defaultBold ? "Helvetica-Bold" : "Helvetica")));
    // The authored tab is not a painted space; text:s remains visible.
    assert.equal(footer.map(glyph => glyph.unicode).join(""), "ABCDEFGHIJ KLMNOP");
    assert.deepEqual(footer.map(glyph => glyph.fontName), [true, true, false, true, false, true, true, false, true, true, true, true, true, false, defaultBold, false, defaultBold].map(bold => bold ? "LiberationSerif-Bold" : "LiberationSerif"));
    assert.ok(footer.find(glyph => glyph.unicode === "L")!.baselineY < footer.find(glyph => glyph.unicode === "K")!.baselineY);
  });

  it(`retains the attached ODT page footer separately from the body (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-footer.odt", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.ok(page.extractText().includes("FOOTER marker"));
    assert.ok(page.extractText().includes("BODY marker"));
    const lines = pdf.extractPages()[0]!.blocks.flatMap(block => block.lines);
    const footer = lines.find(line => line.text === "FOOTER marker")!;
    const body = lines.find(line => line.text === "BODY marker")!;
    assert.ok(footer.bbox[3] < body.bbox[1]);
    assert.ok(footer.bbox[3] < 72);

  });

  // The shell command delegates to the file API; cover the pagination matrix once.
  if (route === "file") for (const selection of ["default", "explicit", "inherited"]) it(`repeats only the ${selection} master-page footer below every page (${route})`, async () => {
    const {result, diagnostic, output} = await convert(document(selection, "FOOTER &amp; <text:span>preserved</text:span>", 120), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output), body: string[] = [];
    assert.ok(pdf.pageCount >= 3);
    for (const page of pdf.extractPages()) {
      const lines = page.blocks.flatMap(block => block.lines), footers = lines.filter(line => line.text === "FOOTER & preserved");
      assert.equal(footers.length, 1);
      assert.ok(lines.every(line => !line.text.includes("WRONG FOOTER")));
      for (const line of lines.filter(line => line.text.startsWith("P"))) {
        assert.ok(footers[0]!.bbox[3] < line.bbox[1]);
        body.push(line.text);
      }
    }
    assert.deepEqual(body, Array.from({length: 120}, (_, i) => `P${i}`));
  });

  it(`does not borrow an unselected master page's footer (${route})`, async () => {
    const {result, diagnostic, output} = await convert(document("explicit", ""), route);
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(PdfDocument.load(output).extractText().trim(), "P0");
  });

  it(`preserves headers, page dimensions and body margins with a footer (${route})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document("explicit")));
    const pages = [];
    for (const footer of ["", "<style:footer><text:p>FOOTER</text:p></style:footer>"]) {
      entries["styles.xml"] = new TextEncoder().encode(`<office:document-styles ${namespaces} xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="600pt" fo:page-height="800pt" fo:margin-top="90pt" fo:margin-bottom="80pt" fo:margin-left="85pt" fo:margin-right="75pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Selected" style:page-layout-name="Layout"><style:header><text:p>HEADER</text:p></style:header>${footer}</style:master-page></office:master-styles></office:document-styles>`);
      const {result, diagnostic, output} = await convert(createStoredZipArchive(entries), route);
      assert.equal(result.exitCode, 0, diagnostic);
      const pdf = PdfDocument.load(output);
      assert.ok(Math.abs(pdf.getPage(0).width - 600.0094488188976) < 0.000001);
      assert.ok(Math.abs(pdf.getPage(0).height - 799.9937007874016) < 0.000001);
      pages.push(pdf.extractPages()[0]!.blocks.flatMap(block => block.lines));
    }
    for (const text of ["HEADER", "P0"]) {
      assert.deepEqual(pages[0]!.find(line => line.text === text)!.bbox, pages[1]!.find(line => line.text === text)!.bbox);
    }
    assert.equal(pages[1]!.find(line => line.text === "P0")!.bbox[0], 85.1);
    assert.equal(pages[1]!.filter(line => line.text === "FOOTER").length, 1);
  });

  for (const hidden of ["header", "footer"]) it(`hides only the disabled ODT ${hidden} (${route})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document("explicit")));
    entries["styles.xml"] = new TextEncoder().encode(`<office:document-styles ${namespaces}><office:master-styles><style:master-page style:name="Selected"><style:header style:display="${hidden !== "header"}"><text:p>HEADER</text:p></style:header><style:footer style:display="${hidden !== "footer"}"><text:p>FOOTER</text:p></style:footer></style:master-page></office:master-styles></office:document-styles>`);
    const {result, diagnostic, output} = await convert(createStoredZipArchive(entries), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const text = PdfDocument.load(output).extractText();
    assert.equal(text.includes("HEADER"), hidden !== "header");
    assert.equal(text.includes("FOOTER"), hidden !== "footer");
    assert.ok(text.includes("P0"));
  });

  for (const missing of ["styles", "master-pages", "paragraph-style"]) it(`handles absent ODT ${missing} (${route})`, async () => {
    const entries = Object.fromEntries(readZipArchiveEntries(document("explicit")));
    if (missing === "styles") delete entries["styles.xml"];
    else entries["styles.xml"] = new TextEncoder().encode(`<office:document-styles ${namespaces}>${missing === "paragraph-style" ? '<office:master-styles><style:master-page style:name="Default"><style:footer><text:p>FOOTER preserved</text:p></style:footer></style:master-page></office:master-styles>' : ""}</office:document-styles>`);
    entries["content.xml"] = new TextEncoder().encode(`<office:document-content ${namespaces}><office:body><office:text><text:p text:style-name="Missing">ROUNDTRIP marker</text:p></office:text></office:body></office:document-content>`);
    const {result, diagnostic, output} = await convert(createStoredZipArchive(entries), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const text = PdfDocument.load(output).extractText();
    assert.ok(text.includes("ROUNDTRIP marker"));
    assert.equal(text.includes("FOOTER preserved"), missing === "paragraph-style");
  });

  it(`preserves the destination when the ODT footer exceeds the page bounds (${route})`, async () => {
    const previous = Uint8Array.of(1, 2, 3);
    const {result, output} = await convert(document("default", "large footer ".repeat(3000)), route, previous);
    assert.equal(result.exitCode, 1);
    assert.deepEqual(output, previous);
  });

  it(`reserves multiline ODT footer space on continuation pages (${route})`, async () => {
    const {result, diagnostic, output} = await convert(document("default", "FOOTER<text:line-break/>Second<text:line-break/>Third<text:line-break/>Fourth", 120), route);
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(output);
    for (const page of pdf.extractPages()) {
      const lines = page.blocks.flatMap(block => block.lines);
      for (const label of ["FOOTER", "Second", "Third", "Fourth"]) assert.equal(lines.filter(line => line.text === label).length, 1);
      const top = lines.find(line => line.text === "FOOTER")!.bbox[3];
      assert.ok(lines.filter(line => line.text.startsWith("P")).every(line => line.bbox[1] > top));
    }
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`cleans up retained ODT footer conversion on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel footer conversion");
  const source = document("inherited", "FOOTER preserved", 120), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.odt", source);
  await writeFuseFile(fs, "/input.pdf", previous);
  const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
    filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
    inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  await assert.rejects(operation, error => mode === "cancel" ? error === failure : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), source);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
});
