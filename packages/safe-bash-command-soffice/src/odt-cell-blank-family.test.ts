import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { openRetainedXml } from "@poe-code/office-xml";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeFileCli } from "./index.js";
import { docxFontFamilies } from "./docx-run-font.js";
import { retainOdtFamilies } from "./retained-odt-families.js";
import { OfficeXml } from "./retained-office-xml.js";

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0.
// PyMuPDF extracted these text, top-origin baseline and size triples from its PDFs.
const cases: {name: string; lines: [string, number, number][]}[] = JSON.parse(await readFile(
  new URL("./fixtures/odt-cell-blank-family/baselines.json", import.meta.url), "utf8"));
for (const {name, lines} of cases) it(`preserves blank-line families and Writer row growth: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-cell-blank-family/${name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr});
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.map(([text]) => text).join(""));
    let offset = 0;
    for (const [text, baseline, size] of lines) {
      for (const glyph of glyphs.slice(offset, offset + text.length)) {
        assert.ok(Math.abs(page.height - glyph.baselineY - baseline) <= 0.06,
          `${text}: expected baseline ${baseline}, got ${page.height - glyph.baselineY}`);
        assert.equal(glyph.fontSize, size);
      }
      offset += text.length;
    }
    let plain = "";
    const cat = await runSofficeFileCli(["--cat", "/input.odt"], {filesystem: fs,
      stdout: {async write(bytes) { plain += new TextDecoder().decode(bytes); }}, stderr});
    assert.equal(cat.exitCode, 0);
    assert.equal(plain, "AB\nR1C2\nR2C1\nR2C2\nAfter\n");
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
  } finally { await fs.destroy(); }
});

it("retains and restores nested span families on blank lines with a one-page storage cache", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const paragraph = '<text:p text:style-name="Sans"><text:line-break/><text:span text:style-name="Mono"><text:span><text:line-break/></text:span><text:span text:style-name="Serif"><text:line-break></text:line-break></text:span><text:line-break/></text:span><text:line-break/></text:p>';
  const xml = await openRetainedXml(toByteSource('<office><styles>' +
    '<style:style style:name="Sans" style:family="paragraph"><style:text-properties fo:font-family="Arial"/></style:style>' +
    '<style:style style:name="Mono" style:family="text"><style:text-properties fo:font-family="Courier New"/></style:style>' +
    '<style:style style:name="Serif" style:family="text"><style:text-properties fo:font-family="Times New Roman"/></style:style>' +
    `</styles>${paragraph.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const families = await retainOdtFamilies(indexed, undefined, storage, signal);
    const actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["line-break"], true)) {
      const family = Number(await families.get(BigInt(element.first)) ?? 0n);
      actual.push(docxFontFamilies[family - 1]);
    }
    assert.deepEqual(actual, Array.from({length: 20}, () => ["Helvetica", "Courier", "Times-Roman", "Courier", "Helvetica"]).flat());
    controller.abort(new Error("stop family retention"));
    await assert.rejects(retainOdtFamilies(indexed, undefined, storage, signal), {message: "stop family retention"});
  } finally { await xml.close(); await storage.close(); await fs.destroy(); }
});
