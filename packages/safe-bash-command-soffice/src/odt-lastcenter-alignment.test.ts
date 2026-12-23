import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {OfficeXml} from "./retained-office-xml.js";
import {retainOdtParagraphProperties} from "./retained-odt-paragraph-properties.js";
import {createSofficeCommand, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-export-justification/lastcenter-pdf.json" with {type: "json"};

for (const fixture of reference.cases) it(`centers the final justified ODT line and preserves left resets: ${fixture.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-export-justification/${fixture.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), fixture.inputSha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.equal(baselines.length, fixture.lines.length);
    for (const [index, expected] of fixture.lines.entries()) {
      const line = glyphs.filter(glyph => glyph.baselineY === baselines[index] && glyph.unicode !== " ");
      assert.equal(line.map(glyph => glyph.unicode).join(""), expected.text);
      assert.ok(line.every(glyph => glyph.fontSize === 18));
      for (const [column, glyph] of line.entries()) {
        assert.ok(Math.abs(glyph.matrix[4] - expected.x[column]!) < 0.6,
          `line ${index}, glyph ${column}: x=${glyph.matrix[4]}, reference=${expected.x[column]}`);
      }
    }
  } finally {await fs.destroy();}
});

it("inherits centered final lines independently of cached paragraph alignment and explicit resets", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office:document-content><office:automatic-styles>
    <style:default-style style:family="paragraph"><style:paragraph-properties fo:text-align="justify" fo:text-align-last="center"/></style:default-style>
    <style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties fo:text-align="left"/></style:style>
    <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties fo:text-align="justify"/></style:style>
    <style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Child"><style:paragraph-properties fo:text-align-last="start"/></style:style>
    </office:automatic-styles><office:body><text:p text:style-name="Parent"/><text:p text:style-name="Child"/>
    <text:p text:style-name="Reset"/><text:p text:style-name="Child"/><text:p text:style-name="Parent"/><text:p/>
    </office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const content = new OfficeXml(xml, storage, signal);
    await content.retain();
    const properties = await retainOdtParagraphProperties(content, undefined, storage, signal), centered = [];
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) centered.push((await properties(paragraph)).centerLastLine);
    assert.deepEqual(centered, [false, true, false, true, false, true]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves existing PDF on centered final-line export ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-export-justification/arial-lastcenter-inherited.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (mode === "cancel") controller.abort();}}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
