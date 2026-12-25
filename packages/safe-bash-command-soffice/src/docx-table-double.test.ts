import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import measurements from "./fixtures/docx-table-double/metrics.json" with {type: "json"};

const routes = ["command", "file", "async", "sync"] as const;
async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-table-double/${name}.docx`, import.meta.url)));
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

// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2). Compare painted intervals,
// allowing different junction segmentation without overlooking gaps or overlaps.
function intervals(paths: {bounds: number[]; width: number}[]) {
  const lines = new Map<string, number[][]>();
  for (const {bounds: [x1, y1, x2, y2], width} of paths) {
    const horizontal = y1 === y2;
    // Writer rounds the horizontal origin to its twip device (at most 0.05pt).
    const key = `${horizontal}:${Math.round((horizontal ? y1! : x1!) * 4) / 4}:${width}`;
    const spans = lines.get(key) ?? [];
    spans.push(horizontal ? [x1!, x2!] : [y1!, y2!]); lines.set(key, spans);
  }
  return [...lines].sort(([a], [b]) => a.localeCompare(b)).map(([key, spans]) => {
    spans.sort((a, b) => a[0]! - b[0]!);
    const merged: number[][] = [];
    for (const span of spans) {
      const previous = merged.at(-1);
      if (previous && span[0]! <= previous[1]! + 0.06) previous[1] = Math.max(previous[1]!, span[1]!);
      else merged.push([...span]);
    }
    return {key, spans: merged};
  });
}

for (const route of routes) for (const sample of measurements)
it(`renders recorded table border geometry: ${sample.name} (${route})`, async () => {
  const display = await convert(await fixture(sample.name), route);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
  assert.ok(Math.abs(display.glyphs[0]!.matrix[4] - sample.firstX) < 0.11, "table indentation reserves the full border span");
  assert.ok(display.glyphs.every(g => g.fontSize === 12 && g.fontName === "LiberationSans"));
  assert.deepEqual([...new Set(display.glyphs.map(g => Math.round((792 - g.baselineY) * 1000) / 1000))].sort((a, b) => a - b), sample.baselines);
  const strokes = display.paths.filter(path => path.strokeColor);
  for (const path of strokes) {
    assert.deepEqual(path.strokeColor, {r: 0, g: 0.4, b: 0.6});
    assert.deepEqual(path.dashArray ?? [], []);
    assert.equal(path.strokeWidth, sample.paths[0]!.width);
  }
  if (sample.name.startsWith("single")) {
    assert.equal(strokes.length, sample.name.endsWith("1") ? 5 : 9);
  }
  assert.equal(new Set(strokes.map(path => JSON.stringify(path.segments))).size, strokes.length, "no duplicate shared strokes");
  const actual = intervals(strokes.map(path => {
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y]] : []);
    return {bounds: [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))], width: path.strokeWidth!};
  }));
  const expected = intervals(sample.paths);
  assert.deepEqual(actual.map(line => line.key), expected.map(line => line.key));
  actual.forEach((line, i) => {
    assert.equal(line.spans.length, expected[i]!.spans.length, line.key);
    line.spans.forEach((span, j) => span.forEach((value, k) => assert.ok(Math.abs(value - expected[i]!.spans[j]![k]!) <= 0.06, `${line.key}: ${value}, expected ${expected[i]!.spans[j]![k]}`)));
  });
});

const edges = ["top", "left", "bottom", "right", "insideH", "insideV"];
const encode = (text: string) => new TextEncoder().encode(text);
function document(direct: string, inherited = "") {
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="table" w:default="1" w:styleId="Base"><w:tblPr><w:tblBorders>${inherited}</w:tblBorders></w:tblPr></w:style></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblBorders>${direct}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[0, 1].map(row => `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/></w:trPr>${[0, 1].map(() => `<w:tc><w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr><w:p><w:r><w:t>Row${row}</w:t><w:br/><w:t>Clipped</w:t><w:br/><w:t>Outside</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)
  });
}
for (const route of ["command", "sync"] as const) {
  it(`resolves double borders with independent widths, colors and nil/none resets (${route})`, async () => {
    const inherited = edges.map(edge => `<w:${edge} w:val="double" w:sz="16" w:color="006699"/>`).join("");
    const direct = '<w:left w:val="nil"/><w:right w:val="none"/><w:bottom w:val="single" w:sz="8" w:color="FF0000"/><w:insideH w:val="double" w:sz="4" w:color="008000"/>';
    const page = await convert(document(direct, inherited), route);
    const strokes = page.paths.filter(path => path.strokeColor);
    assert.equal(strokes.filter(path => path.strokeColor?.r === 1 && path.strokeWidth === 1).length, 1);
    assert.equal(strokes.filter(path => Math.round((path.strokeColor?.g ?? 0) * 255) === 128 && path.strokeWidth === 0.5).length, 4);
    assert.ok(strokes.filter(path => path.strokeColor?.b === 0.6).every(path => path.strokeWidth === 2));
    const verticals = strokes.filter(path => {
      const points = path.segments.flatMap(s => "x" in s ? [s.x] : []);
      return new Set(points).size === 1;
    });
    assert.equal(new Set(verticals.flatMap(path => path.segments.flatMap(s => "x" in s ? [s.x] : []))).size, 2, "only the internal double vertical remains");
    assert.equal(page.paths.filter(path => path.fillColor?.r === 1).length, 4);
    assert.ok(page.paths.indexOf(strokes[0]!) > 1, "first row fill precedes the top border");
    for (const shared of strokes.filter(path => path.strokeWidth === 0.5))
      assert.equal(page.paths.slice(0, page.paths.indexOf(shared)).filter(path => path.fillColor?.r === 1).length, 4, "lower row fill precedes both shared bands");
    for (const glyph of page.glyphs.filter(g => g.unicode === "R")) {
      assert.ok(glyph.clipPaths?.length, "exact rows clip cell text");
      assert.notDeepEqual(glyph.clipRect, page.cropBox, "row clipping is tighter than the page");
    }
    const following = page.glyphs.filter(g => g.baselineY === page.glyphs.at(-1)!.baselineY);
    assert.equal(following.map(g => g.unicode).join(""), "After");
    for (const glyph of following) assert.deepEqual(glyph.clipRect, page.cropBox, "row clipping does not leak into ordinary text");
    assert.deepEqual(await convert(document(inherited), route), await convert(document("", inherited), route), "inherited double borders retain paint and clearance");
  });
  it(`paints double vertical continuations over the next row fill (${route})`, async () => {
    const page = await convert(document(edges.map(edge => `<w:${edge} w:val="double" w:sz="16" w:color="006699"/>`).join("")), route);
    const secondFill = page.paths.indexOf(page.paths.filter(path => path.fillColor?.r === 1).at(-1)!);
    const continuation = page.paths.filter(path => {
      const points = path.segments.flatMap(s => "x" in s ? [[s.x, s.y]] : []);
      return points.length === 2 && points[0]![0] === points[1]![0] && Math.abs(points[0]![1]! - points[1]![1]!) === 2;
    });
    assert.equal(continuation.length, 4);
    assert.ok(continuation.every(path => page.paths.indexOf(path) > secondFill), "fills must not erase the previous row's vertical junctions");
  });
}

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps double table conversion bounded and atomic on ${failure} (${route})`, async t => {
  const input = await fixture("double-16-2");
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
