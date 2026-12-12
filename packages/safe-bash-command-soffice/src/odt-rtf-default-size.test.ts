import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { docxFontFamilies } from "./docx-run-font.js";

function runs(bytes: Uint8Array) {
  const groups = new Map<number, number>(), fonts = new Map<number, number>();
  const result: [string, string | undefined, number][] = [];
  const parser = rtfTextSteps(bytes.length);
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.value);
    else if (event.kind === "text" && event.value !== "\n") result.push([event.value, docxFontFamilies[fonts.get(event.font) ?? 0], event.size]);
    step = parser.next(value);
  }
  return result;
}
async function convert(source: Uint8Array) {
  const filesystem = createMemoryFuseFileSystem();
  await writeFuseFile(filesystem, "/input.odt", source);
  let diagnostic = "";
  const result = await runSofficeFileCli(["--headless", "--convert-to", "rtf", "/input.odt"], {
    filesystem, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
  });
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(filesystem, "/input.odt"), source);
  return readFuseFile(filesystem, "/input.rtf");
}
for (const fixture of ["odt-rtf-font-default-size", "odt-rtf-font-unstyled"]) it(`uses 12pt for unsized body text (${fixture})`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url)));
  const actual = runs(await convert(source));
  assert.ok(actual.length > 0);
  assert.deepEqual(actual, actual.map(([text]) => [text, fixture.endsWith("default-size") ? "Helvetica" : "Times-Roman", 12]));
});
for (const defaultSize of [undefined, 15]) it(`preserves explicit and inherited sizes (paragraph default=${defaultSize})`, async () => {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const source = createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles>
      ${defaultSize ? `<style:default-style style:family="paragraph"><style:text-properties fo:font-size="${defaultSize}pt"/></style:default-style>` : ""}
      <style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-size="18pt"/></style:style>
    </office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"/>
      ${[11, 12, 24].map(size => `<style:style style:name="S${size}" style:family="text"><style:text-properties fo:font-size="${size}pt"/></style:style>`).join("")}
    </office:automatic-styles><office:body><office:text><text:p>A<text:span text:style-name="S11">B<text:span text:style-name="S24">C</text:span>D</text:span><text:span text:style-name="S12">E</text:span>F<text:span text:style-name="Bold">H</text:span></text:p><text:p text:style-name="Child">G</text:p></office:text></office:body></office:document-content>`)
  });
  assert.deepEqual(runs(await convert(source)).map(([text, , size]) => [text, size]), [["A", defaultSize ?? 12], ["B", 11], ["C", 24], ["D", 11], ["E", 12], ["F", defaultSize ?? 12], ["H", defaultSize ?? 12], ["G", 18]]);
});
