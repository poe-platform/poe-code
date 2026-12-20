import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

for (const left of [54, 90]) it(`aligns inherited footer paragraphs and wrapped mixed runs within ${left}/54 margins`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:body><office:text><text:p>BODY</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <style:default-style style:family="paragraph"><style:paragraph-properties fo:text-align="center"/><style:text-properties fo:font-size="12pt" fo:font-family="Arial"/></style:default-style>
      ${["left", "center", "right"].map(alignment => `<style:style style:name="${alignment}" style:family="paragraph"><style:paragraph-properties fo:text-align="${alignment}"/></style:style><style:style style:name="${alignment}Child" style:family="paragraph" style:parent-style-name="${alignment}"/>`).join("")}
      <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
      </office:styles><office:automatic-styles><style:page-layout style:name="Layout"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="${left}pt" fo:margin-right="54pt"/></style:page-layout></office:automatic-styles>
      <office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Layout"><style:footer>
      ${["left", "center", "right", ""].map(alignment => `<text:p${alignment ? ` text:style-name="${alignment}Child"` : ""}>FOOTER <text:span text:style-name="Bold">bold</text:span> marker ${"wrapped words ".repeat(10)}end<text:line-break/>Last</text:p>`).join("")}
      </style:footer></style:master-page></office:master-styles></office:document-styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs.filter(glyph => glyph.baselineY < 400)) {
      const line = lines.get(glyph.baselineY) ?? [];
      line.push(glyph); lines.set(glyph.baselineY, line);
    }
    let paragraph = 0;
    const texts: string[] = [];
    for (const line of lines.values()) {
      const text = line.map(glyph => glyph.unicode).join("");
      texts.push(text);
      const width = line.reduce((sum, glyph) => sum + measureStandard14TextWidth(glyph.unicode, glyph.fontName === "LiberationSans-Bold" ? "Helvetica-Bold" : "Helvetica", 12), 0);
      const alignment = ["left", "center", "right", "center"][paragraph];
      const expected = left + 0.1 + (612 - left - 54 - width) * (alignment === "center" ? 0.5 : alignment === "right" ? 1 : 0);
      assert.ok(Math.abs(line[0]!.bbox[0] - expected) < 0.01, `${alignment}: ${line[0]!.bbox[0]} != ${expected} (${text})`);
      if (text.includes("bold")) assert.equal(line.find(glyph => glyph.unicode === "b")!.fontName, "LiberationSans-Bold");
      if (text === "Last") paragraph++;
    }
    assert.equal(paragraph, 4);
    assert.equal(texts.join("").split(" ").join(""), (`FOOTERboldmarker${"wrappedwords".repeat(10)}endLast`).repeat(4));
  } finally {await fs.destroy();}
});

for (const [name, alignment] of [["arial12", "left"], ["center", "center"], ["right", "right"]] as const) it(`aligns the supplied ${alignment} footer fixture`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-footer-alignment/odt-footer-${name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const glyphs = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.baselineY < 72);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "FOOTER marker");
    assert.ok(glyphs.every(glyph => glyph.fontName === "LiberationSans"));
    const width = measureStandard14TextWidth("FOOTER marker", "Helvetica", 12);
    const expected = 54.1 + (504 - width) * (alignment === "center" ? 0.5 : alignment === "right" ? 1 : 0);
    assert.ok(Math.abs(glyphs[0]!.bbox[0] - expected) < 0.01);
  } finally {await fs.destroy();}
});
