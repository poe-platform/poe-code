import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxPageBorder } from "./docx-page-borders.js";
import { docxTableBorder } from "./docx-table-borders.js";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
type Line = {start: number[]; end: number[]; width: number; color?: number[]};
type Reference = {glyphs: [string, number, number][][]; cases: {input: string; lines: Line[]; glyphs?: Reference["glyphs"]}[]};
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

// Resolve butt-capped strokes into colored quarter-point samples.
// This tolerates Writer's one-twip rounding on solid controls while detecting
// component and corner differences, retaining paint order across split paths.
function ink(lines: Line[], palette: string[]) {
  const pixels = new Uint8Array(612 * 4 * 792 * 4);
  for (const {start, end, width, color = [208, 32, 48]} of lines) {
    const paint = palette.indexOf(color.join(",")) + 1;
    assert.ok(paint > 0, "stroke color must match the recorded WASM palette");
    const [x, y] = start as [number, number], [ex, ey] = end as [number, number];
    const left = Math.min(x, ex) - (x === ex ? width / 2 : 0);
    const right = Math.max(x, ex) + (x === ex ? width / 2 : 0);
    const top = Math.min(y, ey) - (y === ey ? width / 2 : 0);
    const bottom = Math.max(y, ey) + (y === ey ? width / 2 : 0);
    for (let row = Math.max(0, Math.ceil(top * 4 - 0.5)); row < Math.min(792 * 4, Math.ceil(bottom * 4 - 0.5)); row++)
      pixels.fill(paint, row * 612 * 4 + Math.max(0, Math.ceil(left * 4 - 0.5)), row * 612 * 4 + Math.min(612 * 4, Math.ceil(right * 4 - 0.5)));
  }
  return pixels;
}
function checkPdf(pdf: PdfDocument, fixture: Reference["cases"][number], glyphs: Reference["glyphs"]) {
  glyphs = fixture.glyphs ?? glyphs;
  assert.equal(pdf.pageCount, 2);
  const palette = [...new Set(fixture.lines.map(line => (line.color ?? [208, 32, 48]).join(",")))];
  const expected = ink(fixture.lines, palette);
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
      assert.ok(fixture.lines.some(line => line.width === path.strokeWidth));
      assert.deepEqual(path.dashArray ?? [], []);
      const channels = [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b];
      assert.ok(fixture.lines.some(line => (line.color ?? [208, 32, 48]).every((value, i) => Math.abs(value / 255 - channels[i]!) < 0.00001)));
      const color = channels.map(value => Math.round(value * 255));
      let point: {x: number; y: number} | undefined;
      for (const segment of path.segments) {
        if (segment.kind === "move") point = segment;
        else if (segment.kind === "line") {
          assert.ok(point);
          lines.push({start: [point.x, page.height - point.y], end: [segment.x, page.height - segment.y], width: path.strokeWidth!, color});
          point = segment;
        } else assert.fail("page border must contain straight strokes");
      }
    }
    if (fixture.input.includes("Gap") || fixture.input.includes("threeDEmboss") || fixture.input.includes("threeDEngrave") || fixture.input.includes("outset") || fixture.input.includes("inset")) {
      assert.equal(lines.length, fixture.lines.length);
      for (const expected of fixture.lines) {
        assert.ok(lines.some(line => line.width === expected.width && (line.color ?? [208, 32, 48]).every((value, i) => value === (expected.color ?? [208, 32, 48])[i]) && [false, true].some(reverse =>
          [line.start, line.end].every((point, i) => point.every((value, axis) =>
            Math.abs(value - (reverse ? [expected.end, expected.start] : [expected.start, expected.end])[i]![axis]!) < 0.001))
        )), "component positions, widths and corner endpoints match recorded WASM paths");
      }
    }
    const actual = ink(lines, palette);
    assert.ok(Buffer.from(actual).equals(Buffer.from(expected)), `page ${index + 1}: resolved border ink must match the recorded WASM frame, including corners`);
  }
}
for (const style of ["thinThickSmallGap", "thickThinSmallGap", "thinThickMediumGap", "thickThinMediumGap", "thinThickLargeGap", "thickThinLargeGap", "threeDEmboss", "threeDEngrave", "outset", "inset"]) {
  const fixtures = new URL(`./fixtures/docx-page-border-${style.toLowerCase()}/`, import.meta.url);
  const reference: Reference = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));
  for (const route of ["command", "sync"] as const) for (const fixture of reference.cases)
  it(`matches ${style} page borders and controls (${route}, ${fixture.input})`, async () => {
    checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture, reference.glyphs);
  });
  const ioCases = reference.cases.filter(value => value.input.endsWith(`${style}-sz24-sp12.docx`) || value.input.endsWith("mixed-top-large-page-12.docx") || value.input.endsWith("mixed-bottom-small-text-24.docx") || value.input.endsWith("returned-top-large-page-12.docx") || value.input.endsWith("returned-bottom-small-text-24.docx"));
  for (const route of ["file", "async"] as const) for (const fixture of ioCases) it(`exports ${style} page borders through ${route} (${fixture.input})`, async () => {
    checkPdf(await convert(readFileSync(new URL(fixture.input, fixtures)), route), fixture, reference.glyphs);
  });

  for (const fixture of ioCases) for (const [route, failure] of [["command", "none"], ["command", "input limit"], ["command", "storage failure"], ["command", "output limit"], ["command", "cancel publication"], ["file", "output limit"]] as const)
  it(`retains bounded I/O and atomic ${style} page-border publication (${route}, ${failure}, ${fixture.input})`, async () => {
    const source = readFileSync(new URL(fixture.input, fixtures));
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
        checkPdf(PdfDocument.load(await readFuseFile(fs, "/input.pdf")), fixture, reference.glyphs);
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally { await fs.destroy(); }
  });

  it(`keeps ${style} page borders separate from table styles and validates their attributes`, () => {
    assert.throws(() => docxTableBorder(style, "24", "D02030"), {message: "Unsupported DOCX table border style"});
    for (const unsupported of ["triple", "wave"])
      assert.throws(() => docxPageBorder(unsupported, "24", "D02030", "12"));
    for (const size of ["", "1", "97", "8.5", "-8"])
      assert.throws(() => docxPageBorder(style, size, "D02030", "12"));
    assert.throws(() => docxPageBorder(style, "24", "invalid", "12"));
    assert.throws(() => docxPageBorder(style, "24", "D02030", "32"));
  });
}
