import assert from "node:assert/strict";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-footnote-table/input.docx", import.meta.url)));
// Direct PDF recorded with @matbee/libreoffice-converter 2.7.2,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Coordinates are baselines from page top.
// Fixtures omit unused package parts/styles; document and note XML are unchanged.
const reference = [
  ["A", 95.5, 693.9], ["B", 167.5, 693.9],
  ["A", 95.5, 705.9], ["B", 167.5, 705.9]
] as const;
function inspect(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Body before 1 Body after1 Note beforeA1B1A2B2 Note after");
  const cells = display.glyphs.filter(g => g.unicode === "A" || g.unicode === "B" && g.baselineY < 200);
  assert.equal(cells.length, 4);
  const horizontals: number[][] = [], verticals = new Map<number, number[]>();
  for (const path of display.paths.filter(path => path.strokeWidth === 0.5)) {
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    const [a, b] = path.segments;
    assert.ok(a?.kind === "move" && b?.kind === "line");
    if (a.y === b.y) horizontals.push([a.x, a.y, b.x, b.y]);
    else {
      assert.equal(a.x, b.x);
      const ys = verticals.get(a.x) ?? [];
      ys.push(a.y, b.y); verticals.set(a.x, ys);
    }
  }
  assert.deepEqual(horizontals, [[89.75, 107.75, 234.25, 107.75], [90.25, 95.75, 233.75, 95.75], [89.75, 83.75, 234.25, 83.75]]);
  assert.deepEqual([...verticals].map(([x, ys]) => [x, Math.max(...ys), Math.min(...ys)]), [[90, 108, 83.5], [162, 107.5, 84], [234, 108, 83.5]]);
  for (const [index, [text, x, y]] of reference.entries()) {
    const glyph = cells[index]!;
    assert.equal(glyph.unicode, text);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.051, `x: ${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(792 - glyph.baselineY - y) < 0.051, `y: ${792 - glyph.baselineY}, expected ${y}`);
    assert.equal(glyph.fontSize, 10);
  }
}
for (const route of ["command", "file", "async", "sync"] as const) it(`renders a DOCX footnote table through ${route}`, async () => {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    inspect(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function changedNote(change: (xml: string) => string) {
  const entries = readZipArchiveEntries(input);
  entries.set("word/footnotes.xml", encode(change(decode(entries.get("word/footnotes.xml")!))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
it("derives footnote columns and row height from authored widths and fonts", async () => {
  const source = changedNote(xml => xml.replaceAll('w:w="2880"', 'w:w="3840"').replaceAll('w:w="1440"', 'w:w="1920"').replaceAll('w:val="20"', 'w:val="28"'));
  const files = new Map([["/input.docx", source]]);
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files)).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const cells = glyphs.filter(g => (g.unicode === "A" || g.unicode === "B") && g.baselineY < 200);
  assert.equal(cells.length, 4);
  assert.equal(cells[1]!.matrix[4] - cells[0]!.matrix[4], 96);
  assert.ok(cells[0]!.baselineY - cells[2]!.baselineY > 12);
  assert.ok(cells.every(g => g.fontSize === 14));
});
it("keeps ordinary body tables outside the footnote area", async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/docx-footnote-table/body.docx", import.meta.url)));
  const files = new Map([["/body.docx", source]]);
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/body.docx"], files)).exitCode, 0);
  const glyphs = PdfDocument.load(files.get("/body.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const cells = glyphs.filter(g => g.unicode === "A");
  assert.equal(cells.length, 2);
  assert.ok(cells.every(g => g.baselineY > 650));
  assert.equal(cells[0]!.matrix[4], 90.1);
  assert.equal(cells[0]!.baselineY - cells[1]!.baselineY, 12);
});
for (const mode of ["cancel", "storage", "output limit", "publish"] as const)
it(`keeps footnote table output atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const previous = encode("previous PDF"), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let triggered = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes('"column":')) {
      triggered = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    const pending = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}});
    if (mode === "storage") assert.equal((await pending).exitCode, 1);
    else await assert.rejects(pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(triggered);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
  } finally {await backing.destroy();}
});
for (const content of ["<w:gridSpan w:val=\"2\"/>", "<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>"])
it("rejects unsupported note cell structures without publishing a flattened table", async () => {
  const source = changedNote(xml => xml.replace("<w:tcPr>", `<w:tcPr>${content}`)), previous = encode("previous PDF");
  const files = new Map([["/input.docx", source], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX footnote table"), result.stderr);
  assert.deepEqual(files.get("/input.pdf"), previous);
});
it("moves the complete table with its numbered note when the reference needs another page", async () => {
  const entries = readZipArchiveEntries(input);
  const body = decode(entries.get("word/document.xml")!)
    .replace('w:h="15840"', 'w:h="6000"')
    .replace('w:numFmt w:val="decimal"/>', 'w:numFmt w:val="decimal"/><w:numStart w:val="9"/>')
    .replace("<w:body>", '<w:body><w:p><w:pPr><w:spacing w:line="2000" w:lineRule="exact"/></w:pPr><w:r><w:t>Filler</w:t></w:r></w:p>');
  entries.set("word/document.xml", encode(body));
  const files = new Map([["/input.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  assert.equal(pdf.getPage(0).extractText().trim(), "Filler");
  const display = pdf.getPage(1).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Body before 9 Body after9 Note beforeA1B1A2B2 Note after");
  const cells = display.glyphs.filter(g => g.unicode === "A");
  assert.ok(cells.every(g => g.baselineY < 120));
  assert.equal(cells[0]!.baselineY - cells[1]!.baselineY, 12);
});
