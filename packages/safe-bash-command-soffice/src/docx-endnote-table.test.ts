import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {RetainedEndnoteTable} from "./retained-docx-endnote-table.js";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-endnote-table/source.docx", import.meta.url)));

function inspect(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), display = page.evaluateDisplayList(), glyphs = display.glyphs;
  const grid = display.paths.filter(path => path.strokeWidth === 0.5);
  assert.equal(grid.length, 9);
  for (const path of grid) assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  const horizontal = grid.filter(path => path.segments[0]?.kind === "move" && path.segments[1]?.kind === "line" && path.segments[0].y === path.segments[1].y);
  assert.equal(horizontal.length, 3);
  for (const [index, path] of horizontal.entries()) {
    const start = path.segments[0]!, end = path.segments[1]!;
    assert.ok(start.kind === "move" && end.kind === "line");
    assert.ok(Math.abs(page.height - start.y - [113.65, 125.65, 137.65][index]!) < 0.06);
    assert.ok(Math.abs(start.x - (index === 1 ? 90.25 : 89.75)) < 0.06);
    assert.ok(Math.abs(end.x - (index === 1 ? 233.75 : 234.25)) < 0.06);
  }
  const vertical = grid.filter(path => !horizontal.includes(path));
  assert.deepEqual([...new Set(vertical.map(path => path.segments[0]!.kind === "move" ? path.segments[0]!.x : NaN))], [90, 162, 234]);
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.equal(text, "Body before 1 Body after1 Note beforeA1B1A2B2 Note after");
  // Recorded direct LibreOffice WASM 24.8 PDF: text baselines, in points from top.
  for (const [label, x, y] of [["A1", 95.5, 123.3], ["B1", 167.5, 123.3], ["A2", 95.5, 135.3], ["B2", 167.5, 135.3], [" Note after", 90.1, 147.3]] as const) {
    const glyph = glyphs[text.indexOf(label)]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.06, `${label}: x=${glyph.matrix[4]}`);
    assert.ok(Math.abs(page.height - glyph.baselineY - y) < 0.06, `${label}: y=${page.height - glyph.baselineY}`);
  }
}

it("renders an endnote table in place through createSofficeCommand", async () => {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/source.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, diagnostic);
    inspect(await readFuseFile(fs, "/source.pdf"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  } finally {await fs.destroy();}
});

it("renders the endnote table through the buffered async API", async () => {
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.pdf")!);
});

it("keeps the same table in body flow", async () => {
  const source = readFileSync(new URL("./fixtures/docx-endnote-table/body.docx", import.meta.url));
  const files = new Map([["/body.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/body.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/body.pdf")!), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "Body beforeA1B1A2B2 Body after");
  const first = glyphs.find(glyph => glyph.unicode === "A")!;
  assert.ok(Math.abs(first.matrix[4] - 90.1) < 0.06);
});

it("uses authored column widths instead of fixture coordinates", async () => {
  const entries = readZipArchiveEntries(input), encode = new TextEncoder(), decode = new TextDecoder();
  entries.set("word/endnotes.xml", encode.encode(decode.decode(entries.get("word/endnotes.xml")).replaceAll('w:w="1440"', 'w:w="2160"').replace('w:w="2880"', 'w:w="4320"')));
  const source = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/wide.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/wide.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/wide.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(glyph => glyph.unicode).join("");
  assert.ok(Math.abs(glyphs[text.indexOf("B1")]!.matrix[4] - glyphs[text.indexOf("A1")]!.matrix[4] - 108) < 0.06);
});

for (const mode of ["file", "input limit", "output limit", "cancel", "storage", "publish"] as const)
it(`retains bounded IO and atomic output for an endnote table (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const previous = new TextEncoder().encode("saved PDF"), original = input.slice();
  let diagnostic = "", visited = false;
  const paragraph = RetainedEndnoteTable.prototype.paragraph;
  t.mock.method(RetainedEndnoteTable.prototype, "paragraph", async function(this: RetainedEndnoteTable, ...args: Parameters<typeof paragraph>) {
    visited = true;
    if (mode === "storage") throw failure;
    if (mode === "cancel") controller.abort(failure);
    return paragraph.apply(this, args);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", previous);
    const pending = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/source.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 1} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (mode === "file") {assert.equal((await pending).exitCode, 0, diagnostic); inspect(await readFuseFile(backing, "/source.pdf"));}
    else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "publish" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), previous);
    }
    if (mode !== "input limit") assert.ok(visited);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
