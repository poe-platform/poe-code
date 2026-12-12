import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, statFusePath, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument, type PdfContentNode } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

for (const [extension, source] of [
  ["txt", "# Heading\nText with <xml> & café.\n  spaces  and\ttabs  \n"],
  // Disable pair kerning for parity with the legacy byte renderer.
  ["rtf", "{\\rtf1\\kerning0 Heading\\par Text with <xml> & caf\\'e9.}"],
  ["md", "# Title\n" + "A paragraph with enough words to wrap across lines. ".repeat(100)],
  // Keep a multi-page line spanning retained text and output chunks.
  ["txt", ""], ["txt", "#   \n"], ["txt", "x".repeat(16385)]
] as const) it(`retains ${extension} PDF layout and text through the file SDK`, async () => {
  const fs = createMemoryFuseFileSystem(), path = "/input." + extension, bytes = new TextEncoder().encode(source);
  await writeFuseFile(fs, path, bytes);
  const args = ["--convert-to", "pdf", path], files = new Map([[path, bytes]]);
  const expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.deepEqual({ ...result, stdout, stderr }, expected);
  const actual = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), wanted = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(actual.pageCount, wanted.pageCount);
  if (source.length >= 1000) assert.ok(actual.pageCount > 1);
  assert.deepEqual(actual.getMetadata(), wanted.getMetadata());
  assert.equal(actual.extractText(), wanted.extractText());
  if (source.length < 1000 && extension === "txt") {
    // Equivalent text matrices can differ below 1e-12pt and cross a raster pixel
    // boundary. Compare text, fonts, color and placement at subpixel precision.
    const glyphs = (document: PdfDocument) => document.getPage(0).evaluateDisplayList().glyphs.map(({unicode, fontName, fontSize, color, bbox}) => ({
      unicode, fontName, fontSize, color, bbox: bbox.map(value => Math.round(value * 1_000_000) / 1_000_000)
    }));
    assert.deepEqual(glyphs(actual), glyphs(wanted));
  } else if (source.length < 1000) assert.deepEqual(actual.getPage(0).renderToPng(), wanted.getPage(0).renderToPng());
});

for (const filter of ["pdf:writer_pdf_Export:{bad}", 'pdf:writer_pdf_Export:{"PageRange":{"value":"2-3"},"SelectPdfVersion":{"value":15}}', 'pdf:writer_pdf_Export:{"PageRange":"1.5-3","SelectPdfVersion":20}', 'pdf:writer_pdf_Export:{"PageRange":"999","SelectPdfVersion":20}'])
it(`preserves retained PDF filter semantics: ${filter}`, async () => {
  const fs = createMemoryFuseFileSystem(), bytes = new TextEncoder().encode("# Title\n" + "Paragraph words. ".repeat(800));
  await writeFuseFile(fs, "/input.md", bytes);
  const args = ["--convert-to", filter, "/input.md"], files = new Map([["/input.md", bytes]]);
  const expected = await runSofficeCli(args, files);
  const filesystem = fs;
  const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, expected.exitCode);
  if (filter.includes('"1.5-3"') || filter.includes('"999"')) {
    assert.equal(result.exitCode, 1);
    await assert.rejects(statFusePath(fs, "/input.pdf"), { code: "ENOENT" });
    assert.equal(files.has("/input.pdf"), false);
    return;
  }
  const actual = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), wanted = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(actual.pageCount, wanted.pageCount); assert.deepEqual(actual.getMetadata(), wanted.getMetadata());
  assert.equal(actual.pageCount, filter.includes('"2-3"') ? 2 : 4);
  assert.equal(actual.extractText(), wanted.extractText()); assert.equal(actual.cos.version, wanted.cos.version);
});

for (const extension of ["odt", "odp"]) it(`retains ${extension} PDF headings and tables without whole-file I/O`, async () => {
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`;
  // Author the legacy byte SDK gaps explicitly; ODT defaults have no paragraph gap.
  const xml = '<office xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><style:style style:name="Heading" style:family="paragraph"><style:text-properties fo:font-weight="bold"/><style:paragraph-properties fo:margin-bottom="4pt"/></style:style><style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-bottom="5pt"/></style:default-style><text:h text:style-name="Heading">Title</text:h><text:p>Body &amp; café</text:p><table:table><table:table-row><table:table-cell>Name</table:table-cell><table:table-cell>Value</table:table-cell></table:table-row><table:table-row><table:table-cell>A</table:table-cell><table:table-cell>12</table:table-cell><table:table-cell>Extra</table:table-cell></table:table-row></table:table><text:p>End</text:p></office>';
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(xml) });
  await writeFuseFile(fs, path, bytes);
  const files = new Map([[path, bytes]]), args = ["--convert-to", "pdf", path];
  const expected = await runSofficeCli(args, files);
  const filesystem = fs;
  let stdout = "", stderr = "";
  const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  assert.deepEqual({ ...result, stdout, stderr }, expected);
  const actual = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), wanted = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(actual.pageCount, wanted.pageCount); assert.deepEqual(actual.getMetadata(), {...wanted.getMetadata(), title: undefined});
  assert.equal(actual.extractText(), wanted.extractText());
  // The byte SDK adds default table borders; retained ODF honors absent borders.
  const display = actual.getPage(0).evaluateDisplayList();
  assert.equal(display.paths.length, 0);
  const glyphs = (document: PdfDocument) => document.getPage(0).evaluateDisplayList().glyphs.map(({unicode, fontName, fontSize, color, bbox}) => ({
    unicode, fontName, fontSize, color, bbox: bbox.map(value => Math.round(value * 1_000_000) / 1_000_000)
  }));
  // Retained Writer uses font-derived table row heights; the legacy renderer
  // still uses a fixed cell grid. Compare typography and check row geometry directly.
  assert.deepEqual(glyphs(actual).map(({bbox: _bbox, ...glyph}) => glyph), glyphs(wanted).map(({bbox: _bbox, ...glyph}) => glyph));
  const text = display.glyphs.map(glyph => glyph.unicode).join("");
  const at = (label: string) => display.glyphs[text.indexOf(label)]!;
  assert.equal(at("Name").baselineY, at("Value").baselineY);
  assert.equal(at("A").baselineY, at("12").baselineY);
  assert.equal(at("A").baselineY, at("Extra").baselineY);
  assert.ok(at("Body").baselineY > at("Name").baselineY);
  assert.ok(at("Name").baselineY > at("A").baselineY);
  assert.ok(at("A").baselineY > at("End").baselineY);
  assert.ok(at("Name").matrix[4] < at("Value").matrix[4]);
  assert.ok(at("12").matrix[4] < at("Extra").matrix[4]);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, "input.pdf"].sort());
});

for (const filter of ["pdf", 'pdf:writer_pdf_Export:{"PageRange":"2-3","SelectPdfVersion":15}']) it(`spills OpenDocument PDF tables and preserves page filters: ${filter}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const xml = '<office><text:h>Pages</text:h><table:table>' + '<table:table-row><table:table-cell>A</table:table-cell><table:table-cell>B</table:table-cell></table:table-row>'.repeat(100) + (filter === "pdf" ? '<table:table-row><table:table-cell>' + ' '.repeat(1100000) + 'Spilled cell</table:table-cell></table:table-row>' : '') + '</table:table></office>';
  const bytes = createStoredZipArchive({ "content.xml": new TextEncoder().encode(xml) });
  await writeFuseFile(fs, "/input.odt", bytes);
  const files = new Map([["/input.odt", bytes]]), args = ["--convert-to", filter, "/input.odt"];
  const expected = await runSofficeCli(args, files);
  let largest = 0;
  const filesystem = new Proxy(fs, {get(target,key){if(key==="publish")return async(parent:Parameters<NonNullable<typeof target.publish>>[0],name:Uint8Array,chunks:AsyncIterable<Uint8Array>,options:Parameters<NonNullable<typeof target.publish>>[3])=>{
 const source=(async function*(){for await(const bytes of chunks){largest=Math.max(largest,bytes.length);yield bytes;}})();return target.publish!(parent,name,source,options);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const result = await runSofficeFileCli(args, { filesystem:filesystem, stdout: { async write() {} }, stderr: { async write() {} } });
  assert.equal(result.exitCode, expected.exitCode);
  const actual = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), wanted = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(actual.pageCount, wanted.pageCount); assert.equal(actual.cos.version, wanted.cos.version);
  assert.deepEqual(actual.getMetadata(), {...wanted.getMetadata(), title: undefined});
  const contentText = (document: PdfDocument, first = 0, end = document.pageCount) => {
    const fragments: string[] = [];
    const inspect = (nodes: readonly PdfContentNode[]) => {
      for (const node of nodes) {
        if (node.kind === "graphics-group") inspect(node.ops);
        else if (node.kind === "text-object") for (const command of node.commands)
          if (command.kind === "show-text" && command.token.kind === "string") fragments.push(new TextDecoder().decode(command.token.bytes));
      }
    };
    for (let page = first; page < end; page++) inspect(document.getPage(page).getContentAst());
    return fragments.join("");
  };
  if (filter === "pdf") assert.equal(contentText(actual), contentText(wanted));
  else {
    // Select pages from the retained layout, whose row heights differ from the
    // legacy renderer, and verify filtering does not reflow the selected rows.
    const full = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem, stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(full.exitCode, 0);
    const unfiltered = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(actual.pageCount, 2);
    assert.equal(contentText(actual), contentText(unfiltered, 1, 3));
  }
  assert.ok(largest > 0 && largest <= 16384);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
});
