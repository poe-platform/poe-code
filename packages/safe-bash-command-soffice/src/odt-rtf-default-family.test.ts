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
it("uses Writer serif for the supplied 12pt ODT without a family", async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-font-default-family.odt", import.meta.url)));
  const actual = runs(await convert(source));
  assert.ok(actual.length > 0);
  assert.deepEqual(actual, actual.map(([text]) => [text, "Times New Roman", 12]));
});
for (const defaults of [false, true]) it(`resolves body defaults, parent styles and nested font overrides (authored default=${defaults})`, async () => {
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const source = createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles>
      ${defaults ? '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Courier New"/></style:default-style>' : ""}
      <style:style style:name="Parent" style:family="paragraph"><style:text-properties fo:font-family="Arial"/></style:style>
    </office:styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"><style:text-properties fo:font-size="12pt"/></style:style>
      <style:style style:name="Times" style:family="text"><style:text-properties fo:font-family="Times New Roman"/></style:style>
      <style:style style:name="Arial" style:family="text"><style:text-properties fo:font-family="Arial"/></style:style>
    </office:automatic-styles><office:body><office:text><text:p text:style-name="Body">A<text:span text:style-name="Times">B<text:span text:style-name="Arial">C</text:span>D</text:span>E</text:p><text:p text:style-name="Child">F</text:p></office:text></office:body></office:document-content>`)
  });
  const family = defaults ? "Courier" : "Times New Roman";
  assert.deepEqual(runs(await convert(source)), [["A", family, 12], ["B", "Times New Roman", 12], ["C", "Arial", 12], ["D", "Times New Roman", 12], ["E", family, 12], ["F", "Arial", 12]]);
});
