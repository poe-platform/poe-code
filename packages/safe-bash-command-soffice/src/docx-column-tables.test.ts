import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function fixture(count: number, grid: boolean, total: number | undefined, before = "", after = "", margin = 1800, gap = 720, properties = "") {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${before}<w:tbl><w:tblPr>${properties}<w:tblCellMar>${["top", "left", "bottom", "right"].map(side => `<w:${side} w:type="dxa" w:w="0"/>`).join("")}</w:tblCellMar>${total === undefined ? "" : `<w:tblW w:type="pct" w:w="${total}"/>`}</w:tblPr>${grid ? '<w:tblGrid><w:gridCol w:w="1600"/><w:gridCol w:w="3200"/></w:tblGrid>' : ""}${[1, 2].map(row => `<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr>${["A", "B"].map((label, column) => `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${column ? 3200 : 1600}"/><w:shd w:fill="${column ? "FFDDCC" : "CCFFFF"}"/></w:tcPr>${paragraph(label + row)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${after}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="${margin}" w:right="${margin}"/><w:cols w:num="${count}" w:space="${gap}"/></w:sectPr></w:body></w:document>`)});
}
const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, route: typeof routes[number], valid = true) {
  const original = input.slice(), previous = new TextEncoder().encode("Existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
    await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, valid ? 0 : 1, "stderr" in result ? result.stderr : stderr);
  const output = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (!valid) { assert.deepEqual(output, previous); return; }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded Matbee converter 2.7.2 WASM: Letter, 90pt side margins, 36pt
// gaps, 1:2 cell widths and two 100pt rows. Fill edges stop 0.05pt before
// the next cell; compare row boxes within that tolerance.
for (const route of ["sync", "bytes"] as const) for (const count of [1, 2, 3])
for (const grid of [false, true]) for (const total of [undefined, 2500, 5000]) {
  const columnWidth = (432 - (count - 1) * 36) / count;
  const width = total === undefined ? grid ? 240 : columnWidth : columnWidth * total / 5000;
  it(`lays out ordinary tables in ${count} body columns (${route}, grid=${grid}, total=${total})`, async () => {
    // Absent-total grid controls overflow in WASM; keep them unsupported
    // rather than accepting clipped or missing cell text.
    const display = await convert(fixture(count, grid, total), route, width <= columnWidth);
    if (!display) return;
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "A1B1A2B2");
    assert.ok(display.glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
    const fills = display.paths.filter(path => path.fillColor), boxes = fills.map(path => path.segments[0]);
    assert.equal(boxes.length, 4);
    for (let row = 0; row < 2; row++) for (let cell = 0; cell < 2; cell++) {
      const box = boxes[row * 2 + cell];
      assert.ok(box?.kind === "rect");
      assert.ok(Math.abs(box.x - (90 + cell * width / 3)) < 0.06);
      assert.ok(Math.abs(box.width - width * (cell ? 2 : 1) / 3) < 0.06);
      assert.equal(box.y, 620 - row * 100); assert.equal(box.height, 100);
      const glyph = display.glyphs[(row * 2 + cell) * 2]!;
      assert.ok(Math.abs(glyph.matrix[4] - box.x) < 0.06);
      assert.ok(glyph.baselineY < box.y + 100 && glyph.baselineY > box.y + 80);
      assert.ok(display.glyphs.slice((row * 2 + cell) * 2, (row * 2 + cell + 1) * 2).every(g => g.bbox[2] <= box.x + box.width));
    }
    assert.deepEqual(fills.map(path => Object.values(path.fillColor!).map(n => Math.round(n * 255))), [
      [204, 255, 255], [255, 221, 204], [204, 255, 255], [255, 221, 204]
    ]);
  });
}
for (const route of routes) for (const column of route === "sync" || route === "bytes" ? [0, 1, 2] : [1])
it(`keeps surrounding paragraphs and table in column ${column + 1} (${route})`, async () => {
  const before = '<w:p><w:r>' + Array(column).fill('<w:br w:type="column"/>').join('</w:r></w:p><w:p><w:r>') + '</w:r></w:p>' + paragraph("Before");
  const display = (await convert(fixture(3, false, 5000, before, paragraph("After"), 1440, 360), route))!;
  const text = display.glyphs.map(g => g.unicode).join("");
  assert.equal(text, "BeforeA1B1A2B2After");
  const left = 72 + column * 162;
  for (const label of ["Before", "A1", "A2", "After"]) assert.equal(display.glyphs[text.indexOf(label)]!.matrix[4], left + (label === "Before" || label === "After" ? 0.1 : 0));
  const beforeY = display.glyphs[0]!.baselineY, firstY = display.glyphs[6]!.baselineY, lastY = display.glyphs[10]!.baselineY, afterY = display.glyphs[14]!.baselineY;
  assert.ok(beforeY > firstY); assert.equal(firstY - lastY, 100); assert.ok(lastY - afterY > 80);
  assert.ok(display.glyphs.every(g => g.bbox[0] >= left && g.bbox[2] <= left + 144));
});
// Recorded LibreOffice 2.7.2: two consecutive breaks in an empty paragraph
// put Before at x=234.1pt (column 2). Also cover more breaks and split runs.
for (const route of ["sync", "bytes"] as const) for (const count of [2, 3])
for (const separateRuns of [false, true])
it(`collapses ${count} empty-paragraph column breaks (${route}, separateRuns=${separateRuns})`, async () => {
  const breaks = Array(count).fill('<w:br w:type="column"/>').join(separateRuns ? '</w:r><w:r>' : "");
  const before = `<w:p><w:r>${breaks}</w:r></w:p>` + paragraph("Before");
  const display = (await convert(fixture(3, false, 5000, before, paragraph("After"), 1440, 360), route))!;
  const text = display.glyphs.map(g => g.unicode).join("");
  assert.equal(text, "BeforeA1B1A2B2After");
  for (const label of ["Before", "A1", "A2", "After"])
    assert.equal(display.glyphs[text.indexOf(label)]!.matrix[4], label === "Before" || label === "After" ? 234.1 : 234);
  for (const label of ["B1", "B2"]) assert.equal(display.glyphs[text.indexOf(label)]!.matrix[4], 282);
  const beforeY = display.glyphs[0]!.baselineY, firstY = display.glyphs[6]!.baselineY, lastY = display.glyphs[10]!.baselineY, afterY = display.glyphs[14]!.baselineY;
  assert.ok(beforeY > firstY); assert.equal(firstY - lastY, 100); assert.ok(lastY - afterY > 80);
  assert.ok(display.glyphs.every(g => g.bbox[0] >= 234 && g.bbox[2] <= 378));
});
for (const route of ["sync", "bytes"] as const)
it(`preserves column breaks separated by text in one paragraph (${route})`, async () => {
  const before = paragraph('First</w:t><w:br w:type="column"/><w:t>Second</w:t><w:br w:type="column"/><w:t>Before');
  const display = (await convert(fixture(3, false, 5000, before, paragraph("After"), 1440, 360), route))!;
  const text = display.glyphs.map(g => g.unicode).join("");
  assert.equal(text, "FirstSecondBeforeA1B1A2B2After");
  for (const [label, x] of [["First", 72.1], ["Second", 234.1], ["Before", 396.1], ["A1", 396], ["A2", 396], ["After", 396.1]] as const)
    assert.equal(display.glyphs[text.indexOf(label)]!.matrix[4], x);
});
for (const route of routes) it(`rejects floating column tables atomically (${route})`, async () => {
  await convert(fixture(2, false, 5000, "", "", 1800, 720, '<w:tblpPr w:horzAnchor="page" w:tblpX="1800"/>'), route, false);
});
for (const route of ["sync", "bytes"] as const)
it(`rejects tables that need to split across columns (${route})`, async () => {
  await convert(fixture(2, false, 5000, paragraph("Before").repeat(35)), route, false);
});
for (const route of ["soffice", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps column tables bounded and atomic on ${failure} (${route})`, async t => {
  const input = fixture(2, false, 5000);
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 1 1 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("table storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "table painting reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
