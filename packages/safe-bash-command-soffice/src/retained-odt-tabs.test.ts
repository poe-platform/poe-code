import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { openRetainedXml } from "@poe-code/office-xml";
import { toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";
import { retainOdtTabs } from "./retained-odt-tabs.js";

const encode = (text: string) => new TextEncoder().encode(text);
const defaults = (distance: string | undefined) => distance === undefined ? "" : `<style:default-style style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="${distance}"/></style:default-style>`;
function source(distance: string | undefined, tabs = 1) {
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>${defaults(distance)}</office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-top="72pt" fo:margin-bottom="72pt" fo:margin-left="72pt" fo:margin-right="72pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM"/></office:master-styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="P1" style:family="paragraph"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt" fo:text-align="left"/></style:style><style:style style:name="T1" style:family="text"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" fo:font-weight="normal" style:letter-kerning="false"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P1"><text:span text:style-name="T1">Before${"<text:tab/>".repeat(tabs)}After</text:span></text:p></office:text></office:body></office:document-content>`)
  });
}

// Recorded LibreOfficeDev 24.8.8.0.0 WASM (Matbee 2.7.2), Arial 12pt,
// US Letter, 72pt margins. Both absent and explicit 2cm use 1134 twips;
// authored 56.7pt is the passing control. Compare the recorded float32 PDF
// origins exactly, including the passing control's display-matrix arithmetic.
for (const distance of [undefined, "2cm", "56.7pt"]) for (const [tabs, after] of [[1, 128.8000030517578], [2, 185.5]]) {
  it(`matches recorded Writer ${distance ?? "default"} distance with ${tabs} tabs`, async () => {
    const input = source(distance, tabs), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
      assert.ok(glyphs.every(g => g.fontName === "LiberationSans" && g.fontSize === 12 && g.baselineY === 708.75));
      assert.equal(glyphs[0]!.matrix[4], 72.1);
      assert.equal(Math.fround(glyphs[6]!.matrix[4]), after);
    } finally {await fs.destroy();}
  });
}

it("quantizes interval units before the grid, preserving inherited custom stops and paragraph isolation", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const intervals = ["2cm", "20mm", "0.7875in", "56.7pt", "4.725pc", "75.6px"];
  const stylesXml = await openRetainedXml(toByteSource(`<office:document-styles><office:styles>${defaults("2cm")}${intervals.map((distance, i) => `<style:style style:name="Base${i}" style:family="paragraph"><style:paragraph-properties style:tab-stop-distance="${distance}"><style:tab-stops><style:tab-stop style:position="90.012pt" style:type="right"/></style:tab-stops></style:paragraph-properties></style:style>`).join("")}</office:styles></office:document-styles>`), {signal, workingStorage: {fs, directory: "/"}});
  const contentXml = await openRetainedXml(toByteSource(`<office:document-content><office:automatic-styles>${intervals.map((_, i) => `<style:style style:name="Child${i}" style:family="paragraph" style:parent-style-name="Base${i}"/>`).join("")}</office:automatic-styles><office:body>${intervals.map((_, i) => `<text:p text:style-name="Child${i}"/>`).join("")}<text:p/></office:body></office:document-content>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const styles = new OfficeXml(stylesXml, storage, signal), content = new OfficeXml(contentXml, storage, signal);
    await styles.retain(); await content.retain();
    const tabs = await retainOdtTabs(content, styles, storage, signal);
    assert.equal(tabs.defaultDistance, 56.7);
    const paragraphs = [];
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) paragraphs.push(paragraph);
    for (const [i, distance] of intervals.entries()) {
      const custom = [{position: 90.012, alignment: "right"}];
      assert.deepEqual(await tabs.stops(paragraphs[i]!), custom, distance);
      assert.deepEqual(await tabs.stops(paragraphs[i]!, 140), [...custom,
        {position: 113.4, alignment: "left", automaticInterval: 56.7},
        {position: 140, alignment: "left"}], distance);
    }
    assert.deepEqual(await tabs.stops(paragraphs.at(-1)!, 140), [
      {position: 0, alignment: "left"},
      {position: 56.7, alignment: "left"}, {position: 113.4, alignment: "left", automaticInterval: 56.7}, {position: 140, alignment: "left"}
    ]);
    controller.abort();
    await assert.rejects(tabs.stops(paragraphs[0]!, 140), {name: "AbortError"});
  } finally {
    await contentXml.close(); await stylesXml.close(); await storage.close();
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    await fs.destroy();
  }
});

it("keeps empty-list inheritance specific to RTF and lets nonempty replacements mask the parent", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const stylesXml = await openRetainedXml(toByteSource('<office:document-styles><office:styles><style:style style:name="Base" style:family="paragraph"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="240pt"/></style:tab-stops></style:paragraph-properties></style:style><style:style style:name="Empty" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties><style:tab-stops/></style:paragraph-properties></style:style></office:styles></office:document-styles>'), {signal, workingStorage: {fs, directory: "/"}});
  const contentXml = await openRetainedXml(toByteSource('<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Empty"><style:paragraph-properties><style:tab-stops/></style:paragraph-properties></style:style><style:style style:name="Replace" style:family="paragraph" style:parent-style-name="Child"><style:paragraph-properties><style:tab-stops><style:tab-stop style:position="120pt" style:type="right"/></style:tab-stops></style:paragraph-properties></style:style></office:automatic-styles><office:body><text:p text:style-name="Child"/><text:p text:style-name="Replace"/><text:p text:style-name="Base"/><text:p/></office:body></office:document-content>'), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const styles = new OfficeXml(stylesXml, storage, signal), content = new OfficeXml(contentXml, storage, signal);
    await styles.retain(); await content.retain();
    const tabs = await retainOdtTabs(content, styles, storage, signal);
    const left = [{position: 240, alignment: "left"}], right = [{position: 120, alignment: "right"}];
    const expected = [[[], left], [right, right], [left, left], [[], []]];
    let index = 0;
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) {
      assert.deepEqual(await tabs.stops(paragraph), expected[index]![0]);
      assert.deepEqual(await tabs.stops(paragraph, undefined, true), expected[index]![1]);
      // A preceding RTF lookup must not mutate the PDF/DOCX interpretation.
      assert.deepEqual(await tabs.stops(paragraph), expected[index++]![0]);
    }
    assert.equal(index, expected.length);
  } finally {
    await contentXml.close(); await stylesXml.close(); await storage.close();
    assert.deepEqual(await readFuseDirectory(fs, "/"), []);
    await fs.destroy();
  }
});

for (const failure of ["zero twips", "stop limit", "output limit", "cancel publication"] as const) {
  it(`preserves ODT input and previous PDF on ${failure}`, async () => {
    const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
    const input = source(failure === "zero twips" ? "0.01pt" : failure === "stop limit" ? "0.05pt" : "2cm"), saved = encode("previous PDF");
    const scratch = new Set<unknown>();
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
        const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
      },
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
      async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
      async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
      async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {controller.abort(reason); return backing.publish!(...args);}
    };
    try {
      await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.pdf", saved);
      let diagnostic = "";
      const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 100} : {},
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      if (failure === "cancel publication" || failure === "output limit") {
        await assert.rejects(pending, error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
      } else {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(failure === "zero twips" ? "Invalid ODT tab distance" : "more than 64 stops"), diagnostic);
      }
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
      assert.equal(scratch.size, 0);
      assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await backing.destroy();}
  });
}
