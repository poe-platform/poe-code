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
  try {
    await writeFuseFile(filesystem, "/input.odt", source);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "rtf", "/input.odt"], {
      filesystem, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(filesystem, "/input.odt"), source);
    return await readFuseFile(filesystem, "/input.rtf");
  } finally { await filesystem.destroy(); }
}
for (const [name, family] of [["calibri", "Carlito"], ["cambria", "Caladea"], ["courier", "Courier"], ["times", "Times New Roman"]]) {
  it(`preserves the supplied ${name} ODT font and 12pt size in RTF`, async () => {
    const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-font-${name}.odt`, import.meta.url)));
    const actual = runs(await convert(source));
    assert.ok(actual.length > 0);
    assert.deepEqual(actual, actual.map(([text]) => [text, family, 12]));
  });
}
it("preserves mixed paragraph families, nested overrides, and restored inherited fonts", async () => {
  const source = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><office:automatic-styles>
    <style:style style:name="Body" style:family="paragraph"><style:text-properties fo:font-family="Calibri" fo:font-size="12pt"/></style:style>
    ${["Cambria", "Courier New", "Times New Roman", "Arial"].map((font, id) => `<style:style style:name="F${id}" style:family="text"><style:text-properties fo:font-family="${font}"/></style:style>`).join("")}
    </office:automatic-styles><office:body><office:text><text:p text:style-name="Body">A<text:span text:style-name="F0">B<text:span text:style-name="F1">C</text:span>D</text:span>E<text:span text:style-name="F2">F</text:span><text:span text:style-name="F3">G</text:span>H</text:p></office:text></office:body></office:document-content>`)});
  assert.deepEqual(runs(await convert(source)), [["A", "Carlito", 12], ["B", "Caladea", 12], ["C", "Courier", 12], ["D", "Caladea", 12], ["E", "Carlito", 12], ["F", "Times New Roman", 12], ["G", "Arial", 12], ["H", "Carlito", 12]]);
});
