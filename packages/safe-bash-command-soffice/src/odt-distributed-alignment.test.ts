import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {toByteSource} from "safe-bash-contracts";
import {OfficeXml} from "./retained-office-xml.js";
import {retainOdtParagraphProperties} from "./retained-odt-paragraph-properties.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-export-justification/distributed-pdf.json" with {type: "json"};

for (const fixture of reference.cases) it(`stretches the final ODT line and preserves left resets: ${fixture.name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-export-justification/${fixture.name}.odt`, import.meta.url)));
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.equal(baselines.length, fixture.lines.length);
    for (const [index, expected] of fixture.lines.entries()) {
      const line = glyphs.filter(glyph => glyph.baselineY === baselines[index] && glyph.unicode !== " ");
      assert.equal(line.map(glyph => glyph.unicode).join(""), expected.text.split(" ").join(""));
      assert.ok(line.every(glyph => glyph.fontSize === 18));
      const last = line.at(-1)!;
      // Recorded WASM ink bounds differ slightly from the selected font advance.
      assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - expected.right) < 1,
        `line ${index}: right=${last.matrix[4] + last.advanceWidth}, reference=${expected.right}`);
    }
  } finally { await fs.destroy(); }
});

it("inherits paragraph and final-line alignment independently, including cached parents and explicit resets", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office:document-content><office:automatic-styles>
    <style:default-style style:family="paragraph"><style:paragraph-properties fo:text-align="justify" fo:text-align-last="justify"/></style:default-style>
    <style:style style:name="Parent" style:family="paragraph"><style:paragraph-properties fo:text-align="left"/></style:style>
    <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties fo:text-align="justify"/></style:style>
    <style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Child"><style:paragraph-properties fo:text-align-last="start"/></style:style>
    <style:style style:name="Centered" style:family="paragraph" style:parent-style-name="Child"><style:paragraph-properties fo:text-align-last="center"/></style:style>
    </office:automatic-styles><office:body><text:p text:style-name="Parent"/><text:p text:style-name="Child"/>
    <text:p text:style-name="Reset"/><text:p text:style-name="Child"/><text:p text:style-name="Centered"/><text:p/>
    </office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const content = new OfficeXml(xml, storage, signal);
    await content.retain();
    const properties = await retainOdtParagraphProperties(content, undefined, storage, signal), alignments = [];
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) alignments.push((await properties(paragraph)).alignment);
    assert.deepEqual(alignments, [undefined, "distribute", "both", "distribute", "both", "distribute"]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const mode of ["cancel", "output-limit"] as const) it(`preserves existing PDF on distributed export ${mode}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-export-justification/arial-distributed-inherited.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
