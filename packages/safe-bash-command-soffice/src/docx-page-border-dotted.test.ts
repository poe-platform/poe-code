import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = new URL("./fixtures/docx-page-border-dotted/", import.meta.url);
type Route = "command" | "file" | "async" | "sync";
type Line = {start: number[]; end: number[]; width: number; dash: readonly number[]; phase: number};
const reference: {glyphs: [string, number, number][][]; cases: {input: string; lines: Line[]}[]} = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));
async function convert(input: Uint8Array, route: Route) {
  const fs = createQuotaFuseFileSystem(createMemoryFuseFileSystem(), {maxBytes: 16 * 1024 * 1024});
  const original = new Uint8Array(input), previous = new TextEncoder().encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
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

// Resolve butt-capped strokes into a union of painted quarter-point samples.
// This tolerates Writer's one-twip rounding on solid controls while detecting
// phase, direction and corner differences, independently of path order/splitting.
function ink(lines: Line[]) {
  const pixels = new Uint8Array(612 * 4 * 792 * 4);
  for (const {start, end, width, dash, phase} of lines) {
    const [x, y] = start as [number, number], [ex, ey] = end as [number, number];
    const length = Math.hypot(ex - x, ey - y), dx = (ex - x) / length, dy = (ey - y) / length;
    const pattern = dash.length ? dash : [length, length];
    let offset = -phase, index = 0;
    while (offset < length) {
      const next = offset + pattern[index % pattern.length]!;
      if (index % 2 === 0 && next > 0) {
        const a = Math.max(0, offset), b = Math.min(length, next);
        const left = Math.min(x + a * dx, x + b * dx) - (dy ? width / 2 : 0);
        const right = Math.max(x + a * dx, x + b * dx) + (dy ? width / 2 : 0);
        const top = Math.min(y + a * dy, y + b * dy) - (dx ? width / 2 : 0);
        const bottom = Math.max(y + a * dy, y + b * dy) + (dx ? width / 2 : 0);
        for (let row = Math.max(0, Math.ceil(top * 4 - 0.5)); row < Math.min(792 * 4, Math.ceil(bottom * 4 - 0.5)); row++)
          pixels.fill(1, row * 612 * 4 + Math.max(0, Math.ceil(left * 4 - 0.5)), row * 612 * 4 + Math.min(612 * 4, Math.ceil(right * 4 - 0.5)));
      }
      offset = next; index++;
    }
  }
  return pixels;
}
function checkPdf(pdf: PdfDocument, fixture: typeof reference.cases[number], glyphs = reference.glyphs) {
  assert.equal(pdf.pageCount, 2);
  const expected = ink(fixture.lines);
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
    const lines: Line[] = [];
    for (const path of display.paths) {
      assert.equal(path.lineCap ?? 0, 0);
      assert.equal(path.dashPhase ?? 0, 0);
      assert.equal(path.strokeWidth, fixture.lines[0]!.width);
      for (const [key, value] of Object.entries({r: 208 / 255, g: 32 / 255, b: 48 / 255})) assert.ok(Math.abs(path.strokeColor![key as "r" | "g" | "b"] - value) < 0.00001);
      let point: {x: number; y: number} | undefined;
      for (const segment of path.segments) {
        if (segment.kind === "move") point = segment;
        else if (segment.kind === "line") {
          assert.ok(point);
          lines.push({start: [point.x, page.height - point.y], end: [segment.x, page.height - segment.y], width: path.strokeWidth!, dash: path.dashArray ?? [], phase: path.dashPhase ?? 0});
          point = segment;
        } else assert.fail("page border must contain straight strokes");
      }
    }
    const actual = ink(lines);
    assert.ok(Buffer.from(actual).equals(Buffer.from(expected)), `page ${index + 1}: resolved border ink must match the recorded WASM frame, including corners`);
  }
}
const mixedReference: {cases: (typeof reference.cases[number] & {glyphs: typeof reference.glyphs})[]} = JSON.parse(readFileSync(new URL("mixed-reference.json", fixtures), "utf8"));
for (const route of ["command", "file", "async", "sync"] as const) for (const fixture of mixedReference.cases)
it(`matches recorded mixed-side corner ink (${route}, ${fixture.input})`, async () => {
  checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture, fixture.glyphs);
});
for (const route of ["command", "sync"] as const) for (const fixture of reference.cases)
it(`matches recorded page-border patterns and solid controls (${route}, ${fixture.input})`, async () => {
  checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture);
});
for (const route of ["file", "async"] as const)
for (const fixture of reference.cases.filter(value => value.input.startsWith("dashSmallGap-") || value.input.startsWith("dotDotDash-") || value.input.startsWith("dotDash-") || value.input.startsWith("single-")))
it(`matches recorded dash-dot borders and solid controls (${route}, ${fixture.input})`, async () => {
  checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture);
});
for (const [input, styles] of [
  ["mixed-dashSmallGap.docx", ["single", "dashed", "dotted", "dashSmallGap"]],
  ["mixed-dashSmallGap-horizontal.docx", ["dashSmallGap", "single", "dashSmallGap", "single"]],
  ["mixed-dotDotDash.docx", ["single", "dashed", "dotted", "dotDotDash"]],
  ["mixed-dotDotDash-horizontal.docx", ["dotDotDash", "single", "dotDotDash", "single"]],
  ["mixed-dotDash.docx", ["single", "dashed", "dotted", "dotDash"]],
  ["mixed-dotDash-horizontal.docx", ["dotDash", "single", "dotDash", "single"]]
] as const)
for (const route of ["command", "sync"] as const) it(`keeps dash-dot page sides independent (${route}, ${input})`, async () => {
  // Recorded frames use clockwise order: top, right, bottom, left.
  const lines = styles.map((style, index) =>
    reference.cases.find(value => value.input === `${style}-sz24-sp12.docx`)!.lines[index]!);
  checkPdf(await convert(readFileSync(new URL(input, fixtures)), route), {input, lines});
});
for (const style of ["dotted", "dashed", "double"]) for (const route of ["file", "async"] as const) it(`exports ${style} page borders through ${route}`, async () => {
  const fixture = reference.cases.find(value => value.input === `${style}-sz24-sp12.docx`)!;
  checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture);
});
for (const route of ["command", "sync"] as const) it(`keeps dotted and solid page sides independent (${route})`, async () => {
  const pdf = await convert(readFileSync(new URL("mixed.docx", fixtures)), route);
  for (let index = 0; index < pdf.pageCount; index++) {
    const paths = pdf.getPage(index).evaluateDisplayList().paths;
    assert.equal(paths.length, 4);
    for (const path of paths) {
      const [a, b] = path.segments;
      assert.ok(a && b && "x" in a && "x" in b);
      const dotted = a.x === b.x ? a.x < 300 : a.y < 396;
      assert.deepEqual(path.dashArray ?? [], dotted ? [0.5, 1] : []);
      assert.equal(path.dashPhase ?? 0, 0);
      assert.equal(path.strokeWidth, 3);
    }
  }
});

for (const route of ["command", "sync"] as const) it(`keeps dashed, dotted and solid page sides independent (${route})`, async () => {
  const pdf = await convert(readFileSync(new URL("mixed-dashed.docx", fixtures)), route);
  const dashed = reference.cases.find(value => value.input === "dashed-sz24-sp12.docx")!;
  const dotted = reference.cases.find(value => value.input === "dotted-sz24-sp12.docx")!;
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), lines: Line[] = [];
    for (const path of page.evaluateDisplayList().paths) {
      const [a, b] = path.segments;
      assert.ok(a && b && "x" in a && "x" in b);
      const dash = a.x === b.x ? [8, 2.5] : a.y > 396 ? [] : [0.5, 1];
      assert.deepEqual(path.dashArray ?? [], dash);
      assert.equal(path.dashPhase ?? 0, 0);
      assert.equal(path.lineCap ?? 0, 0);
      assert.equal(path.strokeWidth, 3);
      lines.push({start: [a.x, page.height - a.y], end: [b.x, page.height - b.y], width: path.strokeWidth!, dash: path.dashArray ?? [], phase: path.dashPhase ?? 0});
    }
    const expected = dashed.lines.map((line, i) => i === 0 ? {...line, dash: []} : i === 2 ? dotted.lines[i]! : line);
    assert.ok(Buffer.from(ink(lines)).equals(Buffer.from(ink(expected))), "mixed sides retain their own corner ink");
  }
});

for (const route of ["command", "sync"] as const) it(`keeps double, dashed and solid page sides independent (${route})`, async () => {
  const pdf = await convert(readFileSync(new URL("mixed-double.docx", fixtures)), route);
  for (let index = 0; index < pdf.pageCount; index++) {
    const page = pdf.getPage(index), lines: Line[] = [];
    for (const path of page.evaluateDisplayList().paths) {
      const [a, b] = path.segments;
      assert.ok(a && b && "x" in a && "x" in b);
      assert.equal(path.strokeWidth, 3);
      assert.deepEqual(path.dashArray ?? [], a.y === b.y && a.y < 396 ? [8, 2.5] : []);
      lines.push({start: [a.x, page.height - a.y], end: [b.x, page.height - b.y], width: path.strokeWidth!, dash: path.dashArray ?? [], phase: path.dashPhase ?? 0});
    }
    const paint = ink(lines);
    const painted = (x: number, y: number) => paint[Math.floor(y * 4) * 612 * 4 + Math.floor(x * 4)];
    // Both components join at the top-left; their gap stays empty even at the corner.
    for (const [x, y] of [[13, 13], [19, 19], [100, 13], [100, 19], [13, 100], [19, 100], [598, 100]]) assert.equal(painted(x!, y!), 1);
    for (const [x, y] of [[16, 16], [100, 16], [16, 100], [592, 100]]) assert.equal(painted(x!, y!), 0);
  }
});

for (const style of ["dotted", "dashed", "double", "dotDash", "dotDotDash", "dashSmallGap"])
for (const [route, failure] of [["command", "none"], ["command", "input limit"], ["command", "storage failure"], ["command", "output limit"], ["command", "cancel publication"], ["file", "output limit"]] as const)
it(`retains bounded I/O and atomic ${style} page-border publication (${route}, ${failure})`, async () => {
  const source = readFileSync(new URL(`${style}-sz24-sp12.docx`, fixtures));
  // Reach the injected eighth spill write, while keeping input-limit rejection small.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(failure === "input limit" ? 0 : defaultStorageCacheBytes + 256 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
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
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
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
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else {
      checkPdf(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), reference.cases.find(value => value.input === `${style}-sz24-sp12.docx`)!);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
