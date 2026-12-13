import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-column-separators/reference.json" with {type: "json"};

const encoder = new TextEncoder();
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "soffice" | "libreoffice") {
  const original = input.slice(), previous = encoder.encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally { await fs.destroy(); }
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.11, `${actual} != ${expected}`);

// Recorded @matbee/libreoffice-converter 2.7.2 WASM output, Letter/Arial 12,
// exact 18pt lines. Reference bounds use top-down coordinates. Both its fill
// and stroke paint one narrow separator; compare visible geometry once.
for (const route of ["sync", "bytes"] as const) for (const [name, pages] of Object.entries(reference))
it(`matches recorded column separator geometry: ${name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-column-separators/${name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(actual.length, pages.length);
  for (const [index, expected] of pages.entries()) {
    const {glyphs, paths} = actual[index]!;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text.trimEnd(), expected.lines.map(line => line.text.trimEnd()).join(""));
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    let offset = 0;
    for (const line of expected.lines) {
      for (const [index, x] of line.glyphX.entries()) {
        const glyph = glyphs[offset + index]!;
        near(glyph.matrix[4], x); near(glyph.baselineY, 792 - line.origin[1]!);
      }
      offset += line.text.trimEnd().length;
    }
    const separators = paths.filter(path => path.fillColor);
    assert.equal(separators.length, expected.separators.length);
    for (const [i, bounds] of expected.separators.entries()) {
      const path = separators[i]!, rect = path.segments[0];
      assert.deepEqual(path.fillColor, {r: 0, g: 0, b: 0});
      assert.ok(rect?.kind === "rect");
      near(rect.x, bounds[0]!); near(rect.y, 792 - bounds[3]!);
      near(rect.width, bounds[2]! - bounds[0]!); near(rect.height, bounds[3]! - bounds[1]!);
    }
  }
});
for (const route of ["file", "soffice", "libreoffice"] as const)
it(`preserves separators through the ${route} API`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-column-separators/column-properties-next-sep1-c3-g720-breaks.docx", import.meta.url)));
  assert.deepEqual(await convert(input, route), await convert(input, "bytes"));
});

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="360" w:lineRule="exact"/><w:widowControl w:val="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (separator: string, body: string, count = 2) => createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/><w:cols w:num="${count}" w:space="720" w:sep="${separator}"/></w:sectPr></w:body></w:document>`)});
for (const route of ["sync", "bytes"] as const) {
  for (const separator of ["0", "false", "off", "1", "true", "on"])
  it(`preserves wrapping, fonts and page breaks with sep=${separator} (${route})`, async () => {
    const body = paragraph("A long paragraph that wraps across several lines in the first column. ")
      + '<w:p><w:r><w:br w:type="column"/></w:r></w:p>' + paragraph("Second column")
      + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + paragraph("Next page");
    const expected = await convert(fixture("0", body), route), actual = await convert(fixture(separator, body), route);
    assert.equal(actual.length, 2); assert.equal(actual.length, expected.length);
    for (const [index, page] of actual.entries()) {
      assert.deepEqual(page.glyphs, expected[index]!.glyphs);
      assert.equal(page.paths.filter(path => path.fillColor).length, ["1", "true", "on"].includes(separator) ? 1 : 0);
    }
  });
  it(`resets separator height after natural page overflow (${route})`, async () => {
    const actual = await convert(fixture("1", Array.from({length: 73}, (_, i) => paragraph(`Row ${i}`)).join("")), route);
    assert.equal(actual.length, 2);
    for (const [index, page] of actual.entries()) {
      const rect = page.paths.find(path => path.fillColor)?.segments[0];
      assert.ok(rect?.kind === "rect");
      near(rect.height, index === 0 ? 648 : 18); near(rect.y + rect.height, 720);
    }
  });
  it(`does not paint a separator for a single column (${route})`, async () => {
    const [page] = await convert(fixture("1", paragraph("Single column"), 1), route);
    assert.equal(page!.paths.length, 0);
  });
}

for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps separator rendering bounded and atomic on ${failure}`, async t => {
  const input = fixture("1", paragraph("Body")), backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const previous = encoder.encode("existing PDF"), scratch = new Set<unknown>();
  let painted = false, largestRead = 0, largestWrite = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.1 18 re")) {
      await this.prepare(); painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("separator storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal, limits, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "separator painting reached");
    assert.equal(scratch.size, 0); assert.ok(largestRead <= 16384); assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
