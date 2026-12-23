import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {DocxCharacterGrid} from "./docx-character-grid.js";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/word-character-grid/reference.json" with {type: "json"};

async function convert(input: Uint8Array, extension: string, route: "sync" | "command") {
  const path = `/input.${extension}`, original = input.slice(), args = ["--headless", "--convert-to", "pdf", path];
  if (route === "sync") {
    const files = new Map([[path, input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get("/input.pdf")!;
  }
  const fs = createMemoryFuseFileSystem();
  let stderr = "";
  try {
    await writeFuseFile(fs, path, input);
    const result = await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal,
      command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, path), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${extension}`, "input.pdf"].sort());
    return await readFuseFile(fs, "/input.pdf");
  } finally {await fs.destroy();}
}

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const han = '<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/></w:rPr><w:t>中文中文中文中文</w:t></w:r>';
const section = (mode: string, spacing: number) => `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/><w:docGrid w:type="${mode}" w:linePitch="480" w:charSpace="${spacing}"/></w:sectPr>`;
function document(body: string, styles = "") {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body>${body}</w:body></w:document>`),
    ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)} : {})});
}

for (const route of ["sync", "command"] as const) {
  it(`changes and clears character grids across sections (${route})`, async () => {
    const input = document(`<w:p><w:pPr>${section("linesAndChars", 16384)}</w:pPr>${han}</w:p><w:p><w:pPr>${section("snapToChars", 32768)}</w:pPr>${han}</w:p><w:p>${han}</w:p>${section("default", 32768)}`);
    const pdf = await PdfDocument.load(await convert(input, "docx", route));
    assert.equal(pdf.pageCount, 3);
    for (const [index, name] of ["chars4", "snap8", "plain"].entries()) {
      const glyphs = (await pdf.getPage(index).evaluateDisplayList()).glyphs;
      const expected = reference.cases.find(sample => sample.name === name)!.pages[0]!.slice(0, 8);
      assert.equal(glyphs.length, expected.length);
      for (const [i, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - expected[i]!.x) < 0.06);
    }
  });

  it(`keeps differently colored Latin runs in one naturally spaced grid portion (${route})`, async () => {
    const runs = [["ABCD", "CC0000"], ["1234", "0000CC"]].map(([value, color]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:kern w:val="0"/><w:color w:val="${color}"/></w:rPr><w:t>${value}</w:t></w:r>`).join("");
    const pdf = await PdfDocument.load(await convert(document(`<w:p>${runs}</w:p>${section("snapToChars", 32768)}`), "docx", route));
    const glyphs = (await pdf.getPage(0).evaluateDisplayList()).glyphs;
    const expected = reference.cases.find(sample => sample.name === "snap8")!.pages[0]!.slice(8, 16);
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "ABCD1234");
    for (const [i, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - expected[i]!.x) < 0.06);
    assert.notDeepEqual(glyphs[0]!.color, glyphs[4]!.color);
  });

  it(`uses the default Asian height, including inherited Normal styles (${route})`, async () => {
    for (const [styles, spacing] of [
      ["", 32768],
      ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:rPr><w:sz w:val="26"/></w:rPr></w:style>', 28672],
      ['<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:basedOn w:val="Base"/></w:style><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="28"/></w:rPr></w:style>', 24576],
    ] as const) {
      const pdf = await PdfDocument.load(await convert(document(`<w:p>${han}</w:p>${section("snapToChars", spacing)}`, styles), "docx", route));
      const glyphs = (await pdf.getPage(0).evaluateDisplayList()).glyphs;
      const expected = reference.cases.find(sample => sample.name === "snap8")!.pages[0]!.slice(0, 8);
      for (const [i, glyph] of glyphs.entries()) assert.ok(Math.abs(glyph.matrix[4] - expected[i]!.x) < 0.06, `${i}: ${glyph.matrix[4]} != ${expected[i]!.x}`);
    }
  });
}

it("keeps character-grid portions intact across UTF-8 stream boundaries", async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/word-character-grid/snap8.docx", import.meta.url)));
  const expected = await convert(input, "docx", "command"), stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function* (this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.apply(this, args)) for (let offset = 0; offset < bytes.length; offset += 2) yield bytes.subarray(offset, offset + 2);
  });
  assert.deepEqual(await convert(input, "docx", "command"), expected);
});

for (const failure of ["cancellation", "storage", "output limit"] as const)
  it(`preserves source and existing output, and releases grid scratch on ${failure}`, async t => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/word-character-grid/snap8.odt", import.meta.url)));
    const previous = new TextEncoder().encode("existing PDF"), backing = createMemoryFuseFileSystem(), controller = new AbortController();
    const scratch = new Set<unknown>(), append = DocxCharacterGrid.prototype.append;
    let measured = 0;
    t.mock.method(DocxCharacterGrid.prototype, "append", function (this: DocxCharacterGrid, ...args: Parameters<typeof append>) {
      if (++measured === 4) {
        if (failure === "cancellation") controller.abort();

      }
      return append.apply(this, args);
    });
    const write = PagedStorage.prototype.write;
    t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
      assert.ok(bytes.length <= 16384);
      if (failure === "storage" && measured >= 4) throw new Error("grid storage failed");
      return write.call(this, position, bytes);
    });
    const read = PagedStorage.prototype.read;
    t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
      assert.ok(length <= 16384); return read.call(this, position, length);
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
      assert.ok(measured >= 4);
      assert.equal(scratch.size, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    } finally {await fs.destroy();}
  });

for (const route of ["sync", "command"] as const) for (const extension of ["docx", "odt"]) {
  // ODT uses the retained renderer; the synchronous public route only admits DOCX.
  if (route === "sync" && extension === "odt") continue;
  for (const sample of reference.cases) it(`matches recorded character-grid geometry: ${sample.name} (${extension}, ${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/word-character-grid/${sample.name}.${extension}`, import.meta.url)));
    const pdf = await PdfDocument.load(await convert(input, extension, route));
    assert.equal(pdf.pageCount, sample.pages.length);
    for (const [index, expected] of sample.pages.entries()) {
      const glyphs = (await pdf.getPage(index).evaluateDisplayList()).glyphs.filter(glyph => glyph.unicode.trim());
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), expected.map(glyph => glyph.text).join(""));
      const actualLines: string[] = [], expectedLines: string[] = [];
      for (const [i, glyph] of glyphs.entries()) {
        if (!i || Math.abs(glyph.baselineY - glyphs[i - 1]!.baselineY) > 1) actualLines.push("");
        if (!i || Math.abs(expected[i]!.y - expected[i - 1]!.y) > 1) expectedLines.push("");
        actualLines[actualLines.length - 1] += glyph.unicode;
        expectedLines[expectedLines.length - 1] += expected[i]!.text;
        // These ODT files retain the existing 0.1pt PDF-device origin difference.
        // Compare grid geometry independently of it and unsnapped script spacing.
        if (!["plain", "disabled", "lines", "chars-zero", "snap8-off", "lines-narrow"].includes(sample.name) || i < 16)
          assert.ok(Math.abs(glyph.matrix[4] + (extension === "odt" ? 0.1 : 0) - expected[i]!.x) < 0.06, `${i} ${glyph.unicode}: x ${glyph.matrix[4]} != ${expected[i]!.x}`);
      }
      assert.deepEqual(actualLines, expectedLines);
    }
  });
}
