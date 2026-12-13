import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import reference from "./fixtures/docx-cell-borders/reference.json" with {type: "json"};
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const sides = ["top", "right", "bottom", "left"];

function sharedBorderDocument(orientation: "horizontal" | "vertical", first: readonly [string, number], second: readonly [string, number], alignment = "top", selectedColumn = -1) {
  const rows = [0, 1].map(row => `<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>${["Ab12", "Control"].map((text, column) => {
    const before = orientation === "horizontal" ? row === 0 : column === 0;
    const [color, size] = before ? first : second;
    const edge = orientation === "horizontal" ? before ? "bottom" : "top" : before ? "right" : "left";
    const border = selectedColumn < 0 || selectedColumn === column ? `<w:${edge} w:val="${size ? "single" : "nil"}" w:sz="${size}" w:color="${color}"/>` : "";
    return `<w:tc><w:tcPr><w:tcBorders>${border}</w:tcBorders><w:vAlign w:val="${alignment}"/><w:tcMar>${sides.map(side => `<w:${side} w:w="100"/>`).join("")}</w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${row ? "Next " : ""}${text}</w:t></w:r></w:p></w:tc>`;
  }).join("")}</w:tr>`).join("");
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${rows}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}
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

  it(`paints only the authored cell edges in the thirteen recorded controls (${mode})`, async () => {
    for (const base of ["nil", "single"]) for (const edge of ["plain", ...sides, "all", ...(base === "single" ? ["nil-top"] : [])]) {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-borders/cell-border-override-next-${base}-${edge}.docx`, import.meta.url)));
      const result = await convert(input);
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const paths = display.paths.filter(path => path.strokeColor);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "Ab12Control");
      assert.ok(display.glyphs.every(g => g.fontSize === 12));
      const baseline = 792 - 88.25 - (edge === "top" || edge === "all" ? 2 : base === "single" ? 0.5 : 0);
      assert.ok(display.glyphs.every(g => Math.abs(g.matrix[5]! - baseline) < 0.001), "row clearance follows the widest top border");
      if (edge !== "plain") {
        const expected = reference[`${base}-${edge}` as keyof typeof reference];
        assert.equal(paths.length, expected.length);
        paths.forEach((path, index) => {
          const points = path.segments.flatMap(segment => "x" in segment && "y" in segment ? [[segment.x, 792 - segment.y]] : []);
          const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
          bounds.forEach((value, coordinate) => assert.ok(Math.abs(value - expected[index]!.bounds[coordinate]!) <= 0.051, `${base}-${edge} path ${index} coordinate ${coordinate}: ${value}`));
          assert.equal(path.strokeWidth, expected[index]!.width);
          assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255)), expected[index]!.color);
        });
      }
      const red = paths.filter(path => Math.round(path.strokeColor!.r * 255) === 204);
      assert.equal(red.length, edge === "plain" || edge === "nil-top" ? 0 : edge === "all" ? 4 : 1, `${base}-${edge}`);
      for (const path of red) {
        assert.equal(path.strokeWidth, 2);
        assert.deepEqual([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255)), [204, 51, 0]);
      }
      assert.equal(new Set(paths.map(path => JSON.stringify(path.segments))).size, paths.length, "shared edges are painted once");
      if (base === "nil") assert.equal(paths.length, red.length);
      if (base === "single" && edge === "nil-top") {
        const horizontal = paths.filter(path => { const [a,b] = path.segments.slice(-2); return a && b && "y" in a && "y" in b && a.y === b.y; });
        assert.equal(horizontal.length, 2);
        const top = horizontal[0]!.segments.slice(-2);
        assert.ok("x" in top[0]! && "x" in top[1]!);
        assert.equal(top[1]!.x - top[0]!.x, 120.5);
      }
    }
  });
  // Recorded LibreOffice WASM 2.7.2 shared-edge controls: 90pt rows,
  // Arial 12pt, 5pt cell margins. Equal widths favor the lower/right cell.
  for (const orientation of ["horizontal", "vertical"] as const)
  for (const [name, first, second, expectedColor] of [
    ["redblue", ["CC3300", 16], ["006699", 16], "006699"],
    ["bluered", ["006699", 16], ["CC3300", 16], "CC3300"],
    ["blackwhite", ["000000", 16], ["FFFFFF", 16], "FFFFFF"],
    ["whiteblack", ["FFFFFF", 16], ["000000", 16], "000000"],
    ["firstthin", ["CC3300", 4], ["006699", 16], "006699"],
    ["secondthin", ["CC3300", 16], ["006699", 4], "CC3300"],
    ["firstnil", ["CC3300", 0], ["006699", 16], "006699"],
    ["secondnil", ["CC3300", 16], ["006699", 0], "CC3300"]
  ] as const) it(`uses the same shared border for paint and clearance (${mode}, ${orientation}, ${name})`, async () => {
    const result = await convert(sharedBorderDocument(orientation, first, second));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Ab12ControlNext Ab12Next Control");
    for (const [index, glyph] of display.glyphs.entries()) {
      const baseline = index < 11 ? 88.25 : orientation === "horizontal" ? 180.25 : 178.25;
      assert.ok(Math.abs(792 - glyph.baselineY - baseline) < 0.002, `baseline ${792 - glyph.baselineY}, expected ${baseline}`);
      assert.equal(glyph.fontSize, 12);
    }
    assert.equal(display.glyphs[0]!.matrix[4], 95);
    assert.equal(display.glyphs[4]!.matrix[4], 215);
    assert.equal(display.glyphs[11]!.matrix[4], 95);
    assert.equal(display.glyphs[20]!.matrix[4], 215);
    const paths = display.paths.filter(path => path.strokeColor);
    assert.equal(paths.length, orientation === "horizontal" ? 1 : 2);
    for (const [index, path] of paths.entries()) {
      assert.equal(path.strokeWidth, 2);
      assert.equal([path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255).toString(16).padStart(2, "0")).join("").toUpperCase(), expectedColor);
      const points = path.segments.flatMap(segment => "x" in segment && "y" in segment ? [[segment.x, 792 - segment.y]] : []);
      const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
      assert.deepEqual(bounds, orientation === "horizontal" ? [90, 163, 330, 163] : [210, 72 + index * 90, 210, 162 + index * 90]);
    }
  });

  it(`preserves row alignment with a stronger upper border in either column (${mode})`, async () => {
    for (const column of [0, 1]) for (const [alignment, baseline, factor] of [["top", 88.25, 1], ["center", 121.35, 0.5], ["bottom", 154.45, 0]] as const) {
      const result = await convert(sharedBorderDocument("horizontal", ["CC3300", 16], ["006699", 0], alignment, column));
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      for (const [index, glyph] of display.glyphs.entries())
        assert.ok(Math.abs(792 - glyph.baselineY - baseline - (index < 11 ? 0 : 90 + 2 * factor)) < 0.002, `${alignment} baseline ${792 - glyph.baselineY}`);
      const paths = display.paths.filter(path => path.strokeColor);
      assert.equal(paths.length, 1);
      const points = paths[0]!.segments.flatMap(segment => "x" in segment && "y" in segment ? [[segment.x, 792 - segment.y]] : []);
      assert.deepEqual(points, [[90 + column * 120, 163], [210 + column * 120, 163]]);
    }
  });

  it(`rejects malformed and unsupported cell borders atomically (${mode})`, async () => {
    for (const attributes of ['w:val="single" w:sz="0"', 'w:val="single" w:color="GG0000"', 'w:val="double"', 'w:val="dotted"']) {
      const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc><w:tcPr><w:tcBorders><w:top ${attributes}/></w:tcBorders></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
      const result = await convert(input);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("border"), result.stderr);
    }
  });

  it(`keeps last-cell and lower-row overrides local and resolves shared edges once (${mode})`, async () => {
    const blue = ["top", "right", "bottom", "left", "insideH", "insideV"].map(side => `<w:${side} w:val="single" w:sz="4" w:color="006699"/>`).join("");
    const cell = (text: string, borders = "") => `<w:tc><w:tcPr><w:tcBorders>${borders}</w:tcBorders><w:shd w:fill="EEEEEE"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const red = (side: string, size = 16) => `<w:${side} w:val="single" w:sz="${size}" w:color="CC3300"/>`;
    const row = (cells: string) => `<w:tr><w:trPr><w:trHeight w:val="1000" w:hRule="exact"/></w:trPr>${cells}</w:tr>`;
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblBorders>${blue}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${row(cell("A") + cell("B", red("bottom")))}${row(cell("C", red("right")) + cell("D", red("left", 24) + '<w:top w:val="nil"/>' + red("bottom")))}${row(cell("E") + cell("F"))}${row(cell("G") + cell("H"))}</w:tbl></w:body></w:document>`)});
    const result = await convert(input);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCDEFGH");
    for (const column of [0, 1]) {
      const baselines = [0, 2, 4, 6].map(index => display.glyphs[index + column]!.baselineY);
      assert.ok(Math.abs(baselines[0]! - baselines[1]! - 51.5) < 0.002);
      assert.ok(Math.abs(baselines[1]! - baselines[2]! - 50) < 0.002);
      assert.ok(Math.abs(baselines[2]! - baselines[3]! - 48.5) < 0.002, "clearance resets after the bordered rows");
    }
    const paths = display.paths.filter(path => path.strokeColor);
    const redPaths = paths.filter(path => Math.round(path.strokeColor!.r * 255) === 204);
    assert.equal(redPaths.length, 3, "two last-cell horizontal edges and one shared vertical edge");
    assert.deepEqual(redPaths.map(path => path.strokeWidth), [2, 3, 2]);
    assert.equal(new Set(paths.map(path => JSON.stringify(path.segments))).size, paths.length);
    const vertical = redPaths[1]!.segments.slice(-2);
    assert.ok("x" in vertical[0]! && "x" in vertical[1]!);
    assert.equal(vertical[0]!.x, vertical[1]!.x);
    assert.equal(vertical[0]!.x, 174.25);
    for (const path of [redPaths[0]!, redPaths[2]!]) {
      const start = path.segments.at(-2)!;
      assert.ok("x" in start && start.x >= 172.75, "horizontal override stays in the last column");
    }
  });

}

for (const route of ["file", "command"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps direct cell borders bounded and atomic on ${failure} (${route})`, async t => {
  const input = sharedBorderDocument("horizontal", ["CC3300", 16], ["006699", 0]);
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
