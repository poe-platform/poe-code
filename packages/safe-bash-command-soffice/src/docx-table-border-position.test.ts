import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-border-position/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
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
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1; tests use no reference runtime.
async function fixture(name: string) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-table-border-position/${name}.docx`, import.meta.url)));
}
function close(actual: number, expected: number, label: string, tolerance = 0.06) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual}, expected ${expected}`);
}
for (const route of ["command", "sync", "file", "async"] as const)
for (const sample of measurements.filter(sample => route === "command" || route === "sync" || sample.name === "table-border-position-dotted-8"))
it(`retains positioned table border bounds: ${sample.name} (${route})`, async () => {
  const pdf = await convert(await fixture(sample.name), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.glyphs.map(g => g.char).join(""));
  page.glyphs.forEach((glyph, index) => {
    const expected = sample.glyphs[index]!;
    close(glyph.matrix[4], expected.origin[0]!, `glyph ${index} x`, 0.15);
    // Preserve the buffered renderer's existing table/body placement offsets.
    close(792 - glyph.baselineY, expected.origin[1]! + (route === "sync" ? index < 18 ? 11 : 14 : 0), `glyph ${index} baseline`, 0.001);
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName, "LiberationSans");
  });
  assert.equal(page.paths.length, sample.paths.length);
  page.paths.forEach((path, index) => {
    assert.equal(path.strokeWidth, 0.5);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 1});
    assert.deepEqual(path.dashArray ?? [], sample.name.includes("dotted") ? [0.5, 1] : []);
    assert.equal(path.dashPhase ?? 0, 0);
    assert.equal(path.lineCap ?? 0, 0);
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y - (route === "sync" ? 11 : 0)]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    bounds.forEach((value, edge) => close(value, sample.paths[index]!.rect[edge]!, `border ${index} edge ${edge}`));
  });
});

function variant(input: Uint8Array, change: (xml: string) => string) {
  const entries = readZipArchiveEntries(input);
  entries.set("word/document.xml", encode(change(new TextDecoder().decode(entries.get("word/document.xml")!))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
// Font bands and displacements are rounded on Writer's integer-twip device.
for (const route of ["command", "sync"] as const)
for (const sample of [
  {family: "Arial", size: 18, position: 6, height: 31.2},
  {family: "Courier New", size: 12, position: -8, height: 25.05},
  {family: "Times New Roman", size: 12, position: 8, height: 25.35}
])
it(`keeps source-size bounds through small caps and wrapping (${sample.family}, ${route})`, async () => {
  const input = variant(await fixture("table-border-position-single-8"), xml => xml
    .replaceAll('w:w="6000"', 'w:w="2000"')
    .replaceAll('w:ascii="Arial" w:hAnsi="Arial"', `w:ascii="${sample.family}" w:hAnsi="${sample.family}"`)
    .replaceAll('<w:sz w:val="24"/>', `<w:sz w:val="${sample.size * 2}"/>`)
    .replaceAll('<w:position w:val="8"/>', `<w:smallCaps/><w:position w:val="${sample.position}"/>`)
    .replaceAll('>HH HH<', '>hh hh hh hh hh hh hh hh hh<'));
  const page = (await convert(input, route)).getPage(0).evaluateDisplayList();
  assert.ok(page.paths.length >= 12, "border spans at least three wrapped lines");
  assert.equal(page.paths.length % 4, 0, "each line has a complete border");
  for (let index = 0; index < page.paths.length; index += 4) {
    const ys = page.paths.slice(index, index + 4).flatMap(p => p.segments.flatMap(s => "y" in s ? [s.y] : []));
    close(Math.max(...ys) - Math.min(...ys), sample.height, `line ${index / 4} full source-size border`);
  }
  const letters = page.glyphs.filter(g => g.unicode === "H");
  assert.equal(letters.length, 18);
  letters.forEach(g => close(g.fontSize, sample.size * 0.8, "small-cap paint size"));
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps positioned table borders bounded and atomic on ${failure} (${route})`, async t => {
  const input = await fixture("table-border-position-dotted--8");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0 0 1 RG")) {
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
