import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
// Compact vector bounds and text origins recorded with LibreOffice WASM 2.7.2.
import reference from "./fixtures/docx-row-border-exceptions/reference.json" with {type: "json"};
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";


for (const mode of ["sync", "bytes", "file", "soffice"] as const) {
  async function convert(input: Uint8Array) {
    const previous = new TextEncoder().encode("existing PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "bytes" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await (createSofficeCommand()).execute({command: mode, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = mode === "sync" || mode === "bytes" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(files.get("/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    if (result.exitCode) assert.deepEqual(output, previous);
    await fs.destroy();
    return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
  }

  for (const [name, expected] of Object.entries(reference))
  if (mode === "sync" || mode === "soffice" || name === "nil-all" || name === "single-top-directnil")
  it(`matches recorded row border exceptions ${name} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-row-border-exceptions/${name}.docx`, import.meta.url)));
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Row 1 cell 1Row 1 cell 2Row 2 cell 1Row 2 cell 2Row 3 cell 1Row 3 cell 2");
    for (const [index, origin] of expected.origins.entries()) {
      const glyph = display.glyphs[index * 12]!;
      assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.15, `${name}: text x`);
      assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.01, `${name}: text y`);
    }
    const paths = display.paths.filter(path => path.strokeColor);
    const actual = paths.map(path => {
      const points = path.segments.flatMap(s => "x" in s && "y" in s ? [[s.x, 792 - s.y]] : []);
      return {bounds: [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))], width: path.strokeWidth, color: [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255))};
    });
    // Writer coalesces continuous vertical strokes across row boundaries.
    for (let i = 0; i < actual.length; i++) for (let j = i + 1; j < actual.length; j++) {
      const a = actual[i]!, b = actual[j]!;
      if (a.bounds[0] === a.bounds[2] && b.bounds[0] === b.bounds[2] && a.bounds[0] === b.bounds[0] && a.width === b.width && JSON.stringify(a.color) === JSON.stringify(b.color)
        && Math.max(a.bounds[1]!, b.bounds[1]!) <= Math.min(a.bounds[3]!, b.bounds[3]!)) {
        a.bounds[1] = Math.min(a.bounds[1]!, b.bounds[1]!); a.bounds[3] = Math.max(a.bounds[3]!, b.bounds[3]!);
        actual.splice(j--, 1);
      }
    }
    assert.equal(actual.length, expected.paths.length, name);
    const remaining = [...expected.paths];
    for (const path of actual) {
      const index = remaining.findIndex(w => path.bounds.every((v, i) => Math.abs(v - w.bounds[i]!) < 0.051) && path.width === w.width);
      assert.ok(index >= 0, `${name}: unmatched ${path.bounds}`);
      assert.deepEqual(path.color, remaining[index]!.color);
      remaining.splice(index, 1);
    }
  });
  it(`scales row exception width and clearance to 4pt (${mode})`, async () => {
    const row = (index: number) => `<w:tr>${index === 1 ? '<w:tblPrEx><w:tblBorders><w:top w:val="single" w:sz="32" w:color="CC3300"/></w:tblBorders></w:tblPrEx>' : ""}<w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>${[0, 1].map(() => '<w:tc><w:tcPr><w:tcMar><w:top w:w="100"/></w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>A</w:t></w:r></w:p></w:tc>').join("")}</w:tr>`;
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1, 2].map(row).join("")}</w:tbl><w:sectPr><w:pgMar w:left="1800" w:top="1440"/></w:sectPr></w:body></w:document>`)});
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const paths = display.paths.filter(path => path.strokeColor);
    assert.equal(paths.length, 1);
    assert.equal(paths[0]!.strokeWidth, 4);
    assert.deepEqual(paths[0]!.segments.slice(-2), [{kind: "move", x: 90, y: 628}, {kind: "line", x: 330, y: 628}]);
    assert.equal(display.glyphs[0]!.baselineY - display.glyphs[2]!.baselineY, 94);
    assert.equal(display.glyphs[2]!.baselineY - display.glyphs[4]!.baselineY, 86);
  });

  it(`isolates nested row exceptions from the containing row (${mode})`, async () => {
    const displays = [];
    for (const exception of ["", '<w:tblPrEx><w:tblBorders><w:top w:val="single" w:sz="32" w:color="CC3300"/></w:tblBorders></w:tblPrEx>']) {
      const paragraph = '<w:p><w:r><w:t>A</w:t></w:r></w:p>';
      const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:tbl><w:tr>${exception}<w:tc>${paragraph}</w:tc></w:tr></w:tbl>${paragraph}</w:tc></w:tr><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
      const result = await convert(input);
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      displays.push({paths: display.paths, glyphs: display.glyphs.map(g => ({text: g.unicode, matrix: g.matrix}))});
    }
    assert.deepEqual(displays[1], displays[0], "nested borders cannot seed outer cells or move the containing table");
  });

}

for (const route of ["file", "command"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps row exception borders bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-row-border-exceptions/nil-all.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 0.2 0 RG")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("border storage failed");
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "publication") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {};
    const context = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = route === "file" ? runSofficeFileCli(args, {...context, filesystem: fs, limits})
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {},
        ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "border paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
