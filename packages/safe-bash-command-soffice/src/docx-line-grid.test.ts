import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-line-grid/reference.json" with {type: "json"};

async function convert(input: Uint8Array, route: "sync" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal,
      command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

// Each renderer runs the recorded matrix once. This qualifies vertical body
// layout, not horizontal kerning or editable-format grid preservation.
for (const route of ["sync", "command"] as const) for (const sample of reference.cases)
  it(`matches recorded WASM line-grid body layout: ${sample.name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-line-grid/${sample.name}.docx`, import.meta.url)));
    const pdf = await PdfDocument.load(await convert(input, route));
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

for (const route of ["sync", "command"] as const) {
  it(`resolves each section's grid and clears it in the following section (${route})`, async () => {
    const parts = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-line-grid/plain.docx", import.meta.url))));
    const sections = ["lines18", "lines24", "disabled"];
    const paragraph = (text: string, section = "") => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/>${section}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:sz w:val="22"/><w:kern w:val="0"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const body = sections.map((name, index) => {
      const section = `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/><w:docGrid w:type="${name === "disabled" ? "default" : "lines"}" w:linePitch="${index ? 480 : 360}"/></w:sectPr>`;
      return paragraph("First paragraph.") + paragraph("Second paragraph.") + paragraph("Third paragraph.", index === 2 ? "" : section) + (index === 2 ? section : "");
    }).join("");
    parts.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`));
    const pdf = await PdfDocument.load(await convert(createStoredZipArchive(Object.fromEntries(parts)), route));
    assert.equal(pdf.pageCount, 3);
    for (const [index, name] of sections.entries()) {
      const glyphs = (await pdf.getPage(index).evaluateDisplayList()).glyphs;
      const baselines = [...new Set(glyphs.map(glyph => 792 - glyph.baselineY))];
      const expected = reference.cases.find(sample => sample.name === name)!.pages[0]!.spans.map(span => span.origin[1]!);
      assert.equal(baselines.length, expected.length);
      for (const [line, baseline] of baselines.entries()) assert.ok(Math.abs(baseline - expected[line]!) < 0.06);
    }
  });

  it(`inherits document-default snapping and honors a direct reset (${route})`, async () => {
    for (const name of ["lines24", "on"]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-line-grid/${name}.docx`, import.meta.url)));
      const parts = readZipArchiveEntries(input);
      parts.set("word/styles.xml", new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr><w:snapToGrid w:val="false"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>'));
      const control = new Uint8Array(await readFile(new URL(`./fixtures/docx-line-grid/${name === "on" ? "on" : "off"}.docx`, import.meta.url)));
      assert.deepEqual(await convert(createStoredZipArchive(Object.fromEntries(parts)), route), await convert(control, route));
    }
  });
}

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`releases bounded grid-layout scratch storage and preserves existing output on ${failure}`, async t => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/docx-line-grid/lines24.docx", import.meta.url)));
    const previous = new TextEncoder().encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
    let written = 0;
    t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
      assert.ok(length <= 16384); return read.call(this, position, length);
    });
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384); written += bytes.length;
      if (written > 2048) {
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
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
        limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "storage") assert.equal((await operation).exitCode, 1);
      else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : {message: "Output byte limit exceeded"});
      assert.ok(written > 2048);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally {await fs.destroy();}
  });
