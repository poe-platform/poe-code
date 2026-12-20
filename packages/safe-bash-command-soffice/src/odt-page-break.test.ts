import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:fo="fo" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink"';
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:paragraph-properties ${properties}/></style:style>`;
const document = (body: string, automatic = "", styles = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}>${styles}</office:document-styles>`),
  "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
});

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

{
  it(`exports the supplied ODT page break as two pages (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-page-break/input.odt", import.meta.url)));
    const pdf = await convert(input, "command");
    assert.equal(pdf.pageCount, 2);
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [["First page"], ["Second page"]]);
  });

  it(`inherits named breaks independently of alignment and honors auto overrides (command)`, async () => {
    const pdf = await convert(document('<text:p text:style-name="Child">First</text:p><text:p text:style-name="Child">Second</text:p><text:p text:style-name="Reset">Same page</text:p><text:p text:style-name="Break">Third</text:p>',
      style("Child", 'fo:text-align="center"', "Parent") + style("Reset", 'fo:break-before="auto"', "Child") + style("Break", 'fo:break-before="page"', "Reset"),
      style("Parent", 'fo:break-before="page"') + '<style:style style:name="Parent" style:family="text"><style:paragraph-properties fo:break-before="auto"/></style:style>'), "command");
    assert.equal(pdf.pageCount, 3, "initial break must not create an empty page");
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text))), [["First"], ["Second", "Same page"], ["Third"]]);
    for (let index = 0; index < pdf.pageCount; index++) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      const line = glyphs.filter(glyph => glyph.baselineY === glyphs[0]!.baselineY);
      assert.ok(Math.abs((line[0]!.bbox[0] + line.at(-1)!.bbox[2]) / 2 - 306.1) < 0.2);
    }
  });

  it(`uses default paragraph breaks and explicit auto control (command)`, async () => {
    const pdf = await convert(document('<text:p>First</text:p><text:p>Second</text:p><text:p text:style-name="Reset">Same page</text:p>',
      style("Reset", 'fo:break-before="auto"'), '<style:default-style style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:default-style>'), "command");
    assert.equal(pdf.pageCount, 2);
    assert.equal(pdf.getPage(0).extractText().trim(), "First");
    assert.ok(pdf.getPage(1).extractText().includes("Same page"));
  });

  it(`breaks once before paragraph images while preserving page layout and headers (command)`, async () => {
    const frame = '<draw:frame text:anchor-type="as-char" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame>';
    const pdf = await convert(document(`<text:p text:style-name="Break">First</text:p><text:p text:style-name="Break">${frame}Second${frame}After</text:p>`,
      style("Break", 'fo:break-before="page"'), '<office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="600pt" fo:page-height="800pt" fo:margin-left="90pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Default" style:page-layout-name="Layout"><style:header><text:p>Header</text:p></style:header></style:master-page></office:master-styles>'), "command");
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), display = page.evaluateDisplayList();
      assert.ok(Math.abs(page.width - 600.0094488188976) < 0.000001);
      assert.ok(Math.abs(page.height - 799.9937007874016) < 0.000001);
      assert.ok(page.extractText().includes("Header"));
      assert.equal(display.images.length, index === 0 ? 0 : 2);
      if (index === 1) {
        const second = display.glyphs.find(glyph => glyph.unicode === "S")!;
        assert.equal(display.images[0]!.matrix[4], 90);
        assert.ok(display.images[1]!.matrix[4] > second.matrix[4]);
        assert.ok(display.images.every(image => Math.abs(image.matrix[5] - second.baselineY) < 0.001));
      }
    }
    assert.ok(pdf.getPage(0).extractText().includes("First"));
    assert.ok(!pdf.getPage(0).extractText().includes("Second"));
    assert.ok(pdf.getPage(1).extractText().includes("Second"));
    assert.ok(pdf.getPage(1).extractText().includes("After"));
  });
}
