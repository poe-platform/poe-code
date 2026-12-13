import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = new URL("./fixtures/docx-page-border-offset/", import.meta.url);
type Rect = [number, number, number, number];
type Route = "command" | "file" | "async" | "sync";
const reference: {glyphs: [string, number, number][][]; cases: {input: string; width: number; paint: Rect[]}[]} = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));
async function convert(input: Uint8Array, route: Route) {
  const fs = createMemoryFuseFileSystem(), original = new Uint8Array(input), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(new Uint8Array(files.get("/input.docx")!), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}

// Compare paint unions with the reference's one-twip edge rounding, independent
// of path order, splitting and overlapping corners.
function checkPaint(actual: Rect[], expected: Rect[]) {
  const rects = [...actual, ...expected];
  const xs = [...new Set(rects.flatMap(rect => [rect[0], rect[2]]))].sort((a, b) => a - b);
  const ys = [...new Set(rects.flatMap(rect => [rect[1], rect[3]]))].sort((a, b) => a - b);
  const covers = (rectangles: Rect[], x: number, y: number, tolerance = 0) => rectangles.some(([left, top, right, bottom]) => x >= left - tolerance && x <= right + tolerance && y >= top - tolerance && y <= bottom + tolerance);
  for (let i = 1; i < xs.length; i++) for (let j = 1; j < ys.length; j++) {
    const x = (xs[i - 1]! + xs[i]!) / 2, y = (ys[j - 1]! + ys[j]!) / 2;
    if (covers(actual, x, y)) assert.ok(covers(expected, x, y, 0.051), `unexpected paint at ${x}, ${y}`);
    if (covers(expected, x, y)) assert.ok(covers(actual, x, y, 0.051), `missing paint at ${x}, ${y}`);
  }
}
function checkPdf(pdf: PdfDocument, fixture: typeof reference.cases[number], glyphs = reference.glyphs) {
  assert.equal(pdf.pageCount, 2);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), display = page.evaluateDisplayList();
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(display.glyphs.length, glyphs[index]!.length);
    for (const [i, [char, x, y]] of glyphs[index]!.entries()) {
      const glyph = display.glyphs[i]!;
      assert.equal(glyph.unicode, char);
      assert.ok(Math.abs(glyph.matrix[4] - x) <= 0.11);
      assert.ok(Math.abs(page.height - glyph.baselineY - y) <= 0.11);
      assert.ok(glyph.fontName.includes("LiberationSans")); assert.equal(glyph.fontSize, 12);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
    const paint: Rect[] = [];
    for (const path of display.paths) {
      assert.equal(path.strokeWidth, fixture.width);
      for (const [key, value] of Object.entries({r: 208 / 255, g: 32 / 255, b: 48 / 255})) assert.ok(Math.abs(path.strokeColor![key as "r" | "g" | "b"] - value) < 0.00001);
      let point: {x: number; y: number} | undefined;
      for (const segment of path.segments) {
        if (segment.kind === "move") point = segment;
        else if (segment.kind === "line") {
          assert.ok(point);
          const half = path.strokeWidth / 2, vertical = point.x === segment.x;
          paint.push([Math.min(point.x, segment.x) - (vertical ? half : 0), page.height - Math.max(point.y, segment.y) - (vertical ? 0 : half), Math.max(point.x, segment.x) + (vertical ? half : 0), page.height - Math.min(point.y, segment.y) + (vertical ? 0 : half)]);
          point = segment;
        }
      }
    }
    checkPaint(paint, fixture.paint);
  }
}
for (const route of ["command", "sync"] as const) for (const fixture of reference.cases)
it(`matches recorded page-border paint without moving body glyphs (${route}, ${fixture.input})`, async () => {
  checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture);
});
for (const route of ["file", "async"] as const) it(`exports default text-relative borders through ${route}`, async () => {
  const fixture = reference.cases.find(value => value.input === "page-border-next-omitted-all-sz24-sp12.docx")!;
  checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture);
});

const sideFixtures = new URL("./fixtures/docx-page-border-sides/", import.meta.url);
const sides: {groups: (typeof reference)[]} = JSON.parse(readFileSync(new URL("reference.json", sideFixtures), "utf8"));
for (const group of sides.groups) {
  for (const route of ["command", "sync"] as const) for (const fixture of group.cases)
  it(`bounds isolated page borders by body margins (${route}, ${fixture.input})`, async () => {
    checkPdf(await convert(readFileSync(new URL(fixture.input, sideFixtures)), route), fixture, group.glyphs);
  });
  for (const route of ["file", "async"] as const) it(`exports isolated page borders through ${route} (${group.cases[0]!.input})`, async () => {
    const fixture = group.cases[0]!;
    checkPdf(await convert(readFileSync(new URL(fixture.input, sideFixtures)), route), fixture, group.glyphs);
  });
}

for (const sample of [
  {directory: fixtures, fixture: reference.cases.find(fixture => fixture.input === "page-border-next-text-all-sz24-sp12.docx")!, glyphs: reference.glyphs},
  {directory: sideFixtures, fixture: sides.groups[1]!.cases[1]!, glyphs: sides.groups[1]!.glyphs}
])
for (const [route, failure] of [["command", "none"], ["command", "input limit"], ["command", "storage failure"], ["command", "output limit"], ["command", "cancel publication"], ["file", "output limit"]] as const)
it(`retains bounded I/O and atomic page-border publication (${route}, ${failure}, ${sample.fixture.input})`, async () => {
  const source = readFileSync(new URL(sample.fixture.input, sample.directory));
  // Reach the injected eighth spill write, while keeping input-limit rejection small.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(failure === "input limit" ? 0 : defaultStorageCacheBytes + 256 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/output/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384);
        if (++writes === 8 && failure === "storage failure") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : failure === "input limit" ? {maxInputBytes: input.length - 1} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : failure === "input limit" ? {message: "Input byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    if (failure === "input limit") assert.equal(created, 0);
    else assert.ok(created > 0 && writes > 0);
    assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/output/input.pdf"), saved);
    else {
      checkPdf(PdfDocument.load(await readFuseFile(fs, "/output/input.pdf")), sample.fixture, sample.glyphs);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
  } finally { await fs.destroy(); }
});
