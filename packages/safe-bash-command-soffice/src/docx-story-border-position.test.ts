import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { DocxStoryLines } from "./docx-stories.js";
import { docxRunBorder, docxStoryBorderLines } from "./docx-run-border.js";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-story-border-position/metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
async function fixture(story: string, position: number, change: (xml: string) => string = xml => xml) {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-border-position/${story}.docx`, import.meta.url)));
  const entries = readZipArchiveEntries(input);
  for (const [name, bytes] of entries) if (name.endsWith(".xml")) {
    const xml = new TextDecoder().decode(bytes);
    if (xml.includes('<w:position w:val="0"/>')) entries.set(name, new TextEncoder().encode(change(
      xml.replaceAll('<w:position w:val="0"/>', `<w:position w:val="${position}"/>`))));
  }
  return createStoredZipArchive(Object.fromEntries(entries));
}
function close(actual: number, expected: number, label: string, tolerance = 0.06) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; no reference runtime in tests.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements)
if (route === "command" || route === "sync" || sample.position === 8)
it(`preserves positioned ${sample.story} border bounds (${sample.position}, ${route})`, async () => {
  const page = await convert(await fixture(sample.story, sample.position), route);
  const glyphs = page.glyphs.filter(g => g.unicode.trim()).sort((a, b) => Math.round(a.baselineY * 100) - Math.round(b.baselineY * 100) || a.matrix[4] - b.matrix[4]);
  const expected = [...sample.glyphs].sort((a, b) => Math.round(b.origin[1]! * 100) - Math.round(a.origin[1]! * 100) || a.origin[0]! - b.origin[0]!);
  assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  glyphs.forEach((glyph, index) => {
    const target = expected[index]!;
    close(glyph.matrix[4], target.origin[0]!, `glyph ${index} x`, 0.15);
    close(792 - glyph.baselineY, target.origin[1]!, `glyph ${index} baseline`);
    assert.equal(glyph.fontSize, target.size);
    assert.equal(glyph.fontName, target.font);
  });
  const paths = page.paths.filter(p => p.strokeColor?.b === 1 && p.strokeColor.r === 0 && p.strokeColor.g === 0);
  assert.equal(paths.length, sample.paths.length);
  paths.forEach((path, index) => {
    assert.equal(path.strokeWidth, sample.paths[index]!.width);
    assert.deepEqual(path.dashArray ?? [], []);
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y]] : []);
    const target = sample.paths[index]!.items[0]!.slice(1) as number[][];
    assert.equal(points.length, target.length);
    points.forEach((point, end) => point.forEach((value, axis) => close(value, target[end]![axis]!, `border ${index} endpoint ${end} axis ${axis}`, 0.15)));
  });
});

// MSO1 18pt bands: Arial/Times 20.7pt, Courier 20.4pt. A +/-6 position
// imports as +/-17%, adding 70/69 twips without removing the opposite band.
for (const [fontFamily, height, rise] of [["Helvetica", 24.2, 3.5], ["Times-Roman", 24.2, 3.5], ["Courier", 23.85, 3.45]] as const)
for (const position of [-6, 6])
for (const style of ["single", "double", "thick", "dashed", "dotted", "dotDash", "dotDotDash"])
it(`keeps full ${fontFamily} 18pt positioned ${style} bounds across wrapping (${position})`, () => {
  const layout = new DocxStoryLines(90, 700, 0, true), border = docxRunBorder(style, "4", "0000FF", "3")!;
  layout.add("HH HH HH HH HH HH", {fontFamily, size: 18, position, baselineRise: Math.sign(position) * rise, border});
  layout.endLine();
  assert.ok(layout.lines.length > 1, "text wraps onto multiple bordered lines");
  const before = structuredClone(layout.lines);
  for (const line of layout.lines) {
    const edges = [...docxStoryBorderLines(line, 90, 600)];
    assert.equal(edges.length, style === "double" ? 8 : 4);
    const ys = edges.flatMap(edge => [edge.y1, edge.y2]);
    close(Math.max(...ys) - Math.min(...ys), height + 2 * (border.width + border.space) - 0.05, "full positioned band", 0.001);
    for (const edge of edges) {
      assert.equal(edge.style, border.style);
      assert.equal(edge.strokeWidth, style === "double" ? border.width / 3 : border.width);
      assert.deepEqual(edge.stroke, {r: 0, g: 0, b: 1});
    }
  }
  assert.deepEqual(layout.lines, before, "painting does not alter runs or glyph layout");
});

for (const story of ["header", "footer", "footnote"])
for (const failure of ["none", "limit", "cancel", "storage"] as const)
it(`keeps positioned ${story} borders bounded and atomic (${failure})`, async t => {
  const input = await fixture(story, -8), fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF");
  const controller = new AbortController(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, painted = false, opened = 0;
  const scratch = new Set<unknown>();
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
      await this.prepare();
      painted = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("border storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem,
      stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "limit" ? {maxOutputBytes: 1000} : {}});
    if (failure === "cancel") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "limit") await assert.rejects(operation, {message: "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "storage" ? 1 : 0);
    assert.ok(painted, "border paint reached");
    assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
