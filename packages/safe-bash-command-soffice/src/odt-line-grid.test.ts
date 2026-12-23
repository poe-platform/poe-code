import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {openRetainedXml} from "@poe-code/office-xml";
import {OfficeXml} from "./retained-office-xml.js";
import {retainOdfPageLayouts} from "./retained-odf-page-layout.js";
import {retainOdtParagraphProperties} from "./retained-odt-paragraph-properties.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-line-grid/reference.json" with {type: "json"};

async function convert(input: Uint8Array) {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal,
      command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

// The public command uses the retained ODT renderer. These recorded cases
// qualify body layout, not editable-format grid preservation.
for (const sample of reference.cases)
  it(`matches recorded WASM line-grid body layout: ${sample.name}`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-line-grid/${sample.name}.odt`, import.meta.url)));
    const pdf = await PdfDocument.load(await convert(input));
    assert.equal(pdf.pageCount, sample.pages.length, "page count");
    for (const [index, expected] of sample.pages.entries()) {
      const page = pdf.getPage(index), glyphs = (await page.evaluateDisplayList()).glyphs.filter(glyph => glyph.unicode.trim());
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.spans.map(span => [...span.text].filter(char => char.trim()).join("")).join(""));
      let offset = 0;
      for (const span of expected.spans) for (const character of span.text) {
        if (!character.trim()) continue;
        const glyph = glyphs[offset++]!;
        assert.equal(glyph.fontName, span.font === "Carlito" ? "Carlito-Regular" : span.font);
        assert.equal(glyph.fontSize, span.size);
        assert.ok(Math.abs(expected.size[1]! - glyph.baselineY - span.origin[1]!) < 0.06,
          `${sample.name}, page ${index + 1}: baseline ${expected.size[1]! - glyph.baselineY} != ${span.origin[1]}`);
      }
    }
  });


it("resolves standard-mode defaults, explicit grid heights and counts, and selected masters", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office>
    <style:default-page-layout><style:page-layout-properties style:layout-grid-standard-mode="true"/></style:default-page-layout>
    <style:page-layout style:name="standard"><style:page-layout-properties style:layout-grid-mode="line"/></style:page-layout>
    <style:page-layout style:name="squared"><style:page-layout-properties style:layout-grid-mode="line" style:layout-grid-standard-mode="false"/></style:page-layout>
    <style:page-layout style:name="explicit"><style:page-layout-properties style:layout-grid-mode="line" style:layout-grid-base-height="18pt" style:layout-grid-ruby-height="6pt" style:layout-grid-ruby-below="true" style:layout-grid-lines="26"/></style:page-layout>
    <style:page-layout style:name="disabled"><style:page-layout-properties style:layout-grid-mode="none" style:layout-grid-base-height="invalid"/></style:page-layout>
    ${["standard", "squared", "explicit", "disabled"].map(name => `<style:master-page style:name="${name}" style:page-layout-name="${name}"/>`).join("")}
    </office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const styles = new OfficeXml(xml, storage, signal); await styles.retain();
    const resolve = await retainOdfPageLayouts(styles, storage, signal), grids = [];
    for (const name of ["standard", "squared", "explicit", "disabled"]) {
      const bytes = new TextEncoder().encode(name);
      grids.push((await resolve({position: await storage.append(bytes), size: bytes.length}))?.size.lineGrid);
    }
    assert.deepEqual(grids, [{pitch: 15.6, lines: 44}, {pitch: 30, lines: 20, ruby: 10}, {pitch: 24, lines: 26, ruby: -6}, undefined]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

it("inherits default paragraph snapping through cached styles and honors explicit resets", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const xml = await openRetainedXml(toByteSource(`<office>
    <style:default-style style:family="paragraph"><style:paragraph-properties style:snap-to-layout-grid="false"/></style:default-style>
    <style:style style:name="Parent" style:family="paragraph"/>
    <style:style style:name="On" style:family="paragraph" style:parent-style-name="Parent"><style:paragraph-properties style:snap-to-layout-grid="true"/></style:style>
    <style:style style:name="Off" style:family="paragraph" style:parent-style-name="On"><style:paragraph-properties style:snap-to-layout-grid="false"/></style:style>
    <text:p text:style-name="Parent"/><text:p text:style-name="On"/><text:p text:style-name="Off"/><text:p text:style-name="On"/><text:p/>
    </office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const content = new OfficeXml(xml, storage, signal); await content.retain();
    const resolve = await retainOdtParagraphProperties(content, undefined, storage, signal), snapping = [];
    for await (const paragraph of content.elements(0, content.count, ["p"], true)) snapping.push((await resolve(paragraph)).snapToGrid);
    assert.deepEqual(snapping, [false, true, false, true, false]);
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

it("uses the inherited active master grid and positions reserved ruby height above or below body text", async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const baselines = [];
  for (const [base, ruby, below] of [["24pt", "0pt", "false"], ["18pt", "6pt", "false"], ["18pt", "6pt", "true"]]) {
    const input = createStoredZipArchive({
      "content.xml": new TextEncoder().encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Body" style:family="paragraph" style:parent-style-name="Parent"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Body">Grid marker</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": new TextEncoder().encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Parent" style:family="paragraph" style:master-page-name="Chosen"/></office:styles><office:automatic-styles>
        <style:page-layout style:name="wrong"><style:page-layout-properties fo:page-width="900pt" fo:page-height="1000pt" style:layout-grid-mode="none"/></style:page-layout>
        <style:page-layout style:name="grid"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="72pt" style:layout-grid-mode="line" style:layout-grid-base-height="${base}" style:layout-grid-ruby-height="${ruby}" style:layout-grid-ruby-below="${below}" style:layout-grid-lines="26"/></style:page-layout>
        </office:automatic-styles><office:master-styles><style:master-page style:name="Unused" style:page-layout-name="wrong"/><style:master-page style:name="Chosen" style:page-layout-name="grid"/></office:master-styles></office:document-styles>`)
    });
    const pdf = await PdfDocument.load(await convert(input)), page = pdf.getPage(0);
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    baselines.push((await page.evaluateDisplayList()).glyphs[0]!.baselineY);
  }
  assert.ok(Math.abs(baselines[0]! - baselines[1]! - 3) < 0.01);
  assert.ok(Math.abs(baselines[2]! - baselines[0]! - 3) < 0.01);
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`releases bounded grid-layout scratch storage and preserves existing output on ${failure}`, async t => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-line-grid/lines24.odt", import.meta.url)));
    const previous = new TextEncoder().encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
    let written = 0;
    t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
      assert.ok(length <= 16384); return read.call(this, position, length);
    });
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384); written += bytes.length;
      if (written > input.length + 2048) {
        await this.prepare();
        if (failure === "cancellation") controller.abort();
        if (failure === "storage") throw new Error("grid storage failed");
      }
      return write.call(this, position, bytes);
    });
    const fs = {...backing,
      async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
        const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
      },
      async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
    };
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.ok(written > input.length + 2048);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally {await fs.destroy();}
  });
