import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {docxTableBorder} from "./docx-table-borders.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const routes = ["command", "file", "async", "sync"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual(buffered ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.docx", "/input.pdf"]);
    return PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}
// Recorded LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2.
const references = JSON.parse(await readFile(new URL("./fixtures/docx-table-thick/wasm.json", import.meta.url), "utf8")) as {
  name: string; glyphs: {text: string; x: number; y: number; size: number}[];
  paths: {rect: number[]; width: number}[];
}[];
for (const route of routes) for (const reference of references)
if (route === "command" || route === "sync" || reference.name.endsWith(route === "file" ? "-16-2" : "-4-1"))
it(`matches recorded table border ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-thick/${reference.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.text).join(""));
  page.glyphs.forEach((glyph, index) => {
    const target = reference.glyphs[index]!;
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.2, "glyph x");
    assert.ok(Math.abs(792 - glyph.baselineY - target.y) < 0.002, "glyph baseline");
    assert.equal(glyph.fontSize, target.size);
    assert.equal(glyph.fontName, "LiberationSans");
  });
  const lines = page.paths.map(path => {
    assert.deepEqual(path.dashArray ?? [], []);
    assert.equal(path.lineCap ?? 0, 0);
    assert.equal(path.dashPhase ?? 0, 0);
    assert.equal(path.strokeWidth, reference.paths[0]!.width);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0.4, b: 0.6});
    const [a, b] = path.segments;
    assert.ok(a?.kind === "move" && b?.kind === "line");
    return {rect: [Math.min(a.x, b.x), 792 - Math.max(a.y, b.y), Math.max(a.x, b.x), 792 - Math.min(a.y, b.y)]};
  });
  for (const target of reference.paths) {
    const vertical = target.rect[0] === target.rect[2], axis = vertical ? 1 : 0, fixed = vertical ? 0 : 1;
    const segments = lines.filter(line => Math.abs(line.rect[fixed]! - target.rect[fixed]!) < 0.06 && Math.abs(line.rect[fixed + 2]! - target.rect[fixed + 2]!) < 0.06).sort((a, b) => a.rect[axis]! - b.rect[axis]!);
    assert.ok(segments.length, `missing border ${target.rect}`);
    let end = target.rect[axis]!;
    for (const segment of segments) {
      assert.ok(Math.abs(segment.rect[axis]! - end) < 0.06, "continuous border without overlapping paint");
      end = segment.rect[axis + 2]!;
    }
    assert.ok(Math.abs(end - target.rect[axis + 2]!) < 0.06, "border endpoint");
  }
  assert.equal(lines.length, reference.name.endsWith("-1") ? 5 : 9);
});

const edges = ["top", "left", "bottom", "right", "insideH", "insideV"];
function document(direct: string, inherited = "", height = 25) {
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:default="1" w:styleId="Base"><w:tblPr><w:tblBorders>${inherited}</w:tblBorders></w:tblPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblBorders>${direct}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(row => `<w:tr><w:trPr><w:trHeight w:val="${height * 20}" w:hRule="exact"/></w:trPr>${[0, 1].map(() => `<w:tc><w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr><w:p><w:r><w:t>Row${row}</w:t><w:br/><w:t>Clipped</w:t><w:br/><w:t>Outside</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)
  });
}
for (const route of routes) it(`preserves inherited thick edges, resets, fills, clipping and solid neighbors (${route})`, async () => {
  const inherited = edges.map(edge => `<w:${edge} w:val="thick" w:sz="16" w:color="006699"/>`).join("");
  const direct = '<w:left w:val="nil"/><w:right w:val="none"/><w:bottom w:val="single" w:sz="8" w:color="FF0000"/><w:insideH w:val="thick" w:sz="4" w:color="008000"/>';
  const page = (await convert(document(direct, inherited), route)).getPage(0).evaluateDisplayList();
  const strokes = page.paths.filter(path => path.strokeColor);
  assert.equal(strokes.length, 5);
  assert.ok(strokes.every(path => !(path.dashArray?.length) && !(path.dashPhase)));
  assert.equal(strokes.filter(path => path.strokeWidth === 4).length, 3);
  assert.equal(strokes.filter(path => path.strokeColor?.r === 1 && path.strokeWidth === 1).length, 1);
  assert.equal(strokes.filter(path => Math.round((path.strokeColor?.g ?? 0) * 255) === 128 && path.strokeWidth === 1).length, 1);
  assert.equal(page.paths.filter(path => path.fillColor?.r === 1).length, 4);
  assert.ok(page.paths.indexOf(strokes[0]!) > 1, "row fill precedes top border");
  const shared = strokes.find(path => Math.round((path.strokeColor?.g ?? 0) * 255) === 128)!;
  assert.equal(page.paths.slice(0, page.paths.indexOf(shared)).filter(path => path.fillColor?.r === 1).length, 4, "lower row fill precedes shared border");
  const control = (await convert(document(direct.split('w:val="thick" w:sz="4"').join('w:val="single" w:sz="8"'), inherited.split('w:val="thick" w:sz="16"').join('w:val="single" w:sz="32"')), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(page, control, "thick borders use doubled solid widths for paint, clearance and clipping");
  for (const glyph of page.glyphs.filter(g => g.unicode === "R")) {
    assert.ok(glyph.clipPaths?.length, "exact rows clip text");
    assert.notDeepEqual(glyph.clipRect, page.cropBox, "row clipping is tighter than the page");
  }
  const following = page.glyphs.filter(g => g.baselineY === page.glyphs.at(-1)!.baselineY);
  assert.equal(following.map(g => g.unicode).join(""), "After");
  for (const glyph of following) assert.deepEqual(glyph.clipRect, page.cropBox, "ordinary following text keeps only the page clip");
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps thick table conversion bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-thick/table-border-patterns-next-thick-16-2.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0.4 0.6 RG")) {
      await this.prepare(); painted = true;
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
      : createSofficeCommand({limits}).execute({...context, fs, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource("")});
    if (failure === "cancellation" || failure === "publication") await assert.rejects(async () => operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(async () => operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") assert.ok(painted, "border paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384 && largestWrite <= 16384, `bounded IO: read ${largestRead}, write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});

it("resolves thick border width before layout without changing input validation", () => {
  for (const [size, width] of [[undefined, 1], ["2", 0.5], ["4", 1], ["16", 4], ["96", 24]] as const)
    assert.deepEqual(docxTableBorder("thick", size, "006699"), {style: "single", width, color: "006699"});
  assert.deepEqual(docxTableBorder("thick", undefined, "auto"), {style: "single", width: 1, color: "000000"});
  for (const size of ["", "1", "97", "4.5", "-4", " 4"])
    assert.throws(() => docxTableBorder("thick", size, "006699"), {message: "Invalid DOCX table border size"});
  assert.throws(() => docxTableBorder("thick", "4", "blue"), {message: "Invalid DOCX table border color"});
});
