import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createStoredZipArchive, runSofficeFileCli} from "./index.js";

// Recorded LibreOfficeDev 24.8.8.0.0 WASM origins in points from page top.
for (const tag of ["p", "h"]) for (const [bottom, top, expected] of [
  [0, 0, 79.05], [8, 0, 87.05], [0, 6, 85.05], [8, 6, 93.05],
  [3, 12, 94.05], [12, 3, 94.05], [6, 6, 91.05]
]) it(`adds adjacent ODT ${tag} margins ${bottom}/${top}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-adjacent-spacing/odt-adjacent-spacing-${tag}-${bottom}-${top}.odt`, import.meta.url)));
  await checkOrigins(input, [65.25, expected!], "BeforeAfter");
});

it("accumulates both margins across three ODT paragraphs", async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="54pt" fo:margin-bottom="54pt" fo:margin-left="54pt" fo:margin-right="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="6pt" fo:margin-bottom="8pt"/><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style></office:automatic-styles><office:body><office:text>${["A", "B", "C"].map(text => `<text:p text:style-name="P">${text}</text:p>`).join("")}</office:text></office:body></office:document-content>`)
  });
  await checkOrigins(input, [71.25, 99.05, 126.85], "ABC");
});

async function checkOrigins(input: Uint8Array, expected: number[], text: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), text);
    const origins = [...new Set(glyphs.map(g => page.height - g.baselineY))];
    assert.equal(origins.length, expected.length);
    for (const [index, origin] of origins.entries()) assert.ok(Math.abs(origin - expected[index]!) < 0.1, `${origin} != ${expected[index]}`);
  } finally {await fs.destroy();}
}
