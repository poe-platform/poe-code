import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Independent PDFs from @matbee/libreoffice-converter 2.7.2 (LibreOffice WASM 24.8.8).
// Coordinates below are measured from the top of the Letter page, in points.
const cases = [
  ["odt-footer-baseline/arial8", 8, "Helvetica", [731.35]],
  ["odt-footer-arial11", 11, "Helvetica", [734.15]],
  ["odt-footer-default-size/odt-footer-arial12", 12, "Helvetica", [735.10]],
  ["odt-footer-baseline/arial18", 18, "Helvetica", [734.20]],
  ["odt-footer-size24", 24, "Helvetica", [732.95]],
  ["odt-footer-font-family/odt-footer-times11", 11, "Times-Roman", [734.10]],
  ["odt-footer-arial24-two", 24, "Helvetica", [705.35, 732.95]]
] as const;

for (const route of ["command", "file"] as const) for (const [fixture, size, font, baselines] of cases) {
  it(`anchors ${fixture} footer with font metrics (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    const glyphs = page.evaluateDisplayList().glyphs;
    const footer = glyphs.filter(g => g.baselineY < 100), body = glyphs.filter(g => g.baselineY >= 100);
    assert.equal(footer.map(g => g.unicode).join(""), baselines.length === 1 ? "FOOTER marker" : "FOOTER markerSECOND marker");
    assert.ok(footer.every(g => g.fontSize === size && g.fontName === font));
    assert.equal(body.map(g => g.unicode).join(""), "BODY marker");
    assert.ok(body.every(g => g.fontSize === 11 && g.fontName === "Helvetica" && Math.abs(792 - g.baselineY - 64.3) < 0.001));
    const actual = [...new Set(footer.map(g => 792 - g.baselineY))];
    assert.equal(actual.length, baselines.length);
    for (const [index, expected] of baselines.entries()) assert.ok(Math.abs(actual[index]! - expected) <= 0.051, `${actual[index]} vs ${expected}`);
  });
}

async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.odt", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
}

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
for (const [minimum, inherited, expected] of [["36pt", false, 709.5], ["0pt", false, 736.3], ["36pt", true, 709.5], ["72pt", false, 673.5]] as const) {
  it(`honors ${inherited ? "default" : "selected"} footer minimum ${minimum} and keeps body clear`, async () => {
    const footerStyle = `<style:footer-style><style:header-footer-properties fo:min-height="${minimum}"/></style:footer-style>`;
    const input = createStoredZipArchive({
      "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:body><office:text>${"<text:p>Body</text:p>".repeat(60)}</office:text></office:body></office:document-content>`),
      "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}>
        <office:styles><style:style style:name="Footer" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/><style:text-properties fo:font-family="Arial" fo:font-size="8pt"/></style:style></office:styles>
        <office:automatic-styles><style:default-page-layout>${inherited ? footerStyle : ""}</style:default-page-layout>
          <style:page-layout style:name="Wrong"><style:footer-style><style:header-footer-properties fo:min-height="200pt"/></style:footer-style></style:page-layout>
          <style:page-layout style:name="Selected"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/>${inherited ? "" : footerStyle}</style:page-layout>
        </office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Selected"><style:footer><text:p text:style-name="Footer">Footer</text:p></style:footer></style:master-page></office:master-styles>
      </office:document-styles>`)
    });
    const pdf = await convert(input, "command");
    assert.ok(pdf.pageCount > 1);
    for (let index = 0; index < pdf.pageCount; index++) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      const footer = glyphs.filter(g => g.fontSize === 8), body = glyphs.filter(g => g.fontSize !== 8);
      assert.equal(footer.map(g => g.unicode).join(""), "Footer");
      assert.ok(footer.every(g => Math.abs(792 - g.baselineY - expected) <= 0.051));
      assert.ok(Math.min(...body.map(g => g.bbox[1])) > Math.max(...footer.map(g => g.bbox[3])), "body stays above the footer");
    }
  });
}
