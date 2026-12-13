import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const routes = ["command", "file", "async", "sync"] as const;
const border = (edge: string, width: number) => `<w:${edge} w:val="${width ? "dotDotDash" : "nil"}" w:sz="${width * 8}"/>`;
function document(borders: string, alignment: string, padding = 5, size = 12, height: number | null = 90, rows = 1, inherited = "", cellBorders = "") {
  const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:default="1" w:styleId="Base"><w:tblPr><w:tblBorders>${inherited}</w:tblBorders></w:tblPr></w:style></w:styles>`),
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblBorders>${borders}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${Array.from({length: rows}, () => `<w:tr><w:trPr>${height === null ? "" : `<w:trHeight w:val="${height * 20}" w:hRule="exact"/>`}</w:trPr>${["Ab12", "Control"].map(text => `<w:tc><w:tcPr><w:tcBorders>${cellBorders}</w:tcBorders><w:shd w:fill="FFFF00"/><w:vAlign w:val="${alignment}"/><w:tcMar>${["top", "bottom", "left", "right"].map(edge => `<w:${edge} w:w="${padding * 20}"/>`).join("")}</w:tcMar></w:tcPr>${paragraph(text)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)
  });
}
async function convert(input: Uint8Array, route: typeof routes[number]) {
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
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const buffered = route === "sync" || route === "async";
    assert.deepEqual(buffered ? [...files.keys()].sort() : (await readFuseDirectory(fs, "/")).map(entry => "/" + new TextDecoder().decode(entry.name)).sort(), ["/input.docx", "/input.pdf"]);
    return PdfDocument.load(buffered ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

const references = JSON.parse(await readFile(new URL("./fixtures/docx-table-dot-dot-dash/wasm.json", import.meta.url), "utf8")) as {name: string; paths: {rect: number[]; width: number; dashes: string}[]; glyphs: {char: string; origin: number[]; size: number}[]}[];
for (const route of routes) for (const width of [4, 16]) for (const rows of [1, 2]) it(`renders recorded dotDotDash table borders (${route}, ${width}, ${rows})`, async () => {
  const load = async (style: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-table-dot-dot-dash/table-border-patterns-next-${style}-${width}-${rows}.docx`, import.meta.url))), route);
  const actual = await load("dotDotDash"), single = await load("single");
  assert.deepEqual(actual.glyphs, single.glyphs);
  const reference = references.find(r => r.name === `table-border-patterns-next-dotDotDash-${width}-${rows}`)!;
  assert.equal(actual.glyphs.length, reference.glyphs.length);
  for (const [i, glyph] of actual.glyphs.entries()) {
    const target = reference.glyphs[i]!;
    assert.equal(glyph.unicode, target.char);
    assert.equal(glyph.fontSize, target.size);
    assert.ok(Math.abs(glyph.matrix[4]! - target.origin[0]!) < 0.2);
    assert.ok(Math.abs(792 - glyph.baselineY - target.origin[1]!) < 0.01);
  }
  const paths = actual.paths.filter(p => p.strokeColor);
  assert.equal(paths.length, rows === 1 ? 5 : 9);
  assert.equal(new Set(paths.map(p => JSON.stringify(p.segments))).size, paths.length);
  for (const path of paths) {
    const start = path.segments[0]!, end = path.segments[1]!;
    assert.ok(start.kind === "move" && end.kind === "line");
    const target = reference.paths.find(p => Math.abs(p.rect[0]! - start.x) < 2.1 &&
      (start.x === end.x ? p.rect[0] === p.rect[2] : p.rect[1] === p.rect[3] && Math.abs(p.rect[1]! - (792 - start.y)) < 2.1))!;
    assert.ok(target);
    assert.equal(target.dashes, "[ 8 2.5 2.5 2.5 2.5 2.5 ] 0");
    if (start.x === end.x) {
      assert.ok(Math.abs(start.x - target.rect[0]!) < 0.1);
      assert.ok(start.y > end.y, "vertical dashes run down from the table top");
      assert.ok(792 - start.y >= target.rect[1]! - 0.1);
      assert.ok(792 - end.y <= target.rect[3]! + 0.1);
      assert.ok(Math.abs((path.dashPhase ?? 0) - ((792 - start.y - target.rect[1]!) % 20.5)) < 0.1);
    } else {
      assert.ok(Math.abs(start.x - target.rect[0]!) < 0.1);
      assert.ok(Math.abs(end.x - target.rect[2]!) < 0.1);
      assert.ok(Math.abs(792 - start.y - target.rect[1]!) < 0.1);
      assert.equal(path.dashPhase ?? 0, 0);
    }
    assert.equal(path.strokeWidth, width / 8);
    assert.deepEqual(path.dashArray, [8, 2.5, 2.5, 2.5, 2.5, 2.5]);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0.4, b: 0.6});
  }
  assert.ok(single.paths.every(p => !p.dashArray?.length));
  const solidReference = references.find(r => r.name === `table-border-patterns-next-single-${width}-${rows}`)!;
  const horizontal = single.paths.filter(path => {
    const [start, end] = path.segments;
    return start && end && "y" in start && "y" in end && start.y === end.y;
  });
  const expected = solidReference.paths.filter(path => path.rect[1] === path.rect[3]);
  assert.equal(horizontal.length, expected.length);
  horizontal.forEach((path, index) => {
    assert.equal(path.strokeWidth, width / 8);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0.4, b: 0.6});
    for (const point of path.segments) {
      assert.ok("y" in point);
      assert.equal(792 - point.y, expected[index]!.rect[1], "solid horizontal centerline matches recorded LibreOffice");
    }
  });
});

for (const route of routes) it(`preserves mixed edges, fills, clipping and inherited resets (${route})`, async () => {
  const inherited = border("top", 2) + border("insideH", 1) + border("left", 0.5);
  for (const reset of ["nil", "none"]) {
    const direct = `<w:top w:val="${reset}"/><w:left w:val="single" w:sz="24" w:color="FF0000"/>`;
    const actual = await convert(document(direct, "center", 5, 24, 20, 2, inherited), route);
    const paths = actual.paths.filter(p => p.strokeColor);
    const fills = actual.paths.filter(p => p.fillColor);
    assert.equal(fills.length, 4);
    assert.ok(actual.paths.indexOf(paths.find(p => p.dashArray?.length)!) > actual.paths.indexOf(fills[3]!), "shared border paints after the lower row fill");
    assert.equal(paths.length, 3);
    assert.equal(paths.filter(p => p.dashArray?.length).length, 1);
    assert.ok(actual.glyphs.every(g => g.clipPaths?.length), "exact rows clip overflowing text");
    const solid = await convert(document(direct, "center", 5, 24, 20, 2, inherited.replaceAll("dotDotDash", "single")), route);
    assert.deepEqual(actual.glyphs, solid.glyphs);
    assert.ok(paths.filter(p => !p.dashArray?.length).every(p => p.strokeWidth === 3 && p.strokeColor?.r === 1));
  }
});
for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps dotDotDash table conversion bounded and atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-dot-dot-dash/table-border-patterns-next-dotDotDash-16-2.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("[8 2.5 2.5 2.5 2.5 2.5]")) {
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

for (const route of routes) it(`preserves independent dotDotDash edge widths and colors (${route})`, async () => {
  const edges = ["top", "left", "bottom", "right", "insideH", "insideV"];
  for (const [index, edge] of edges.entries()) {
    const width = [0.25, 0.5, 1, 2, 6, 12][index]!;
    const color = index % 2 ? "FF0000" : "0000FF";
    const paint = `<w:${edge} w:val="dotDotDash" w:sz="${width * 8}" w:color="${color}"/>`;
    const actual = await convert(document(paint, "top", 5, 12, 90, 2), route);
    const paths = actual.paths.filter(p => p.strokeColor);
    assert.equal(paths.length, ["left", "right", "insideV"].includes(edge!) ? 2 : 1);
    for (const path of paths) {
      assert.equal(path.strokeWidth, width, "dotDotDash keeps the authored width without clamping");
      assert.deepEqual(path.strokeColor, index % 2 ? {r: 1, g: 0, b: 0} : {r: 0, g: 0, b: 1});
      assert.deepEqual(path.dashArray, [8, 2.5, 2.5, 2.5, 2.5, 2.5]);
    }
  }
});

for (const route of routes) it(`keeps dotDotDash phase with explicit cell resets (${route})`, async () => {
  const borders = ["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => border(edge, 2)).join("");
  const page = await convert(document(borders, "top", 5, 12, 90, 2, "", '<w:top w:val="nil"/>'), route);
  const verticals = page.paths.filter(path => {
    const [a, b] = path.segments;
    return a?.kind === "move" && b?.kind === "line" && a.x === b.x;
  });
  assert.equal(verticals.length, 6);
  for (const path of verticals) {
    const [a, b] = path.segments;
    assert.ok(a?.kind === "move" && b?.kind === "line");
    assert.ok(a.y > b.y, "cell overrides preserve downward table dash direction");
    assert.equal(path.dashPhase ?? 0, (720 - a.y) % 20.5);
  }
});
