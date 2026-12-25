import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-background-position/metrics.json" with {type: "json"};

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
function geometry(glyph: PdfPlacedGlyph) {
  return {text: glyph.unicode, matrix: glyph.matrix.map(value => Math.round(value * 1e6) / 1e6), size: glyph.fontSize, font: glyph.fontName, color: glyph.color, width: Math.round(glyph.advanceWidth * 1e6) / 1e6};
}
// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Both background kinds
// have identical bounds and glyph origins; keep only compact reference facts.

async function fixture(kind: string, position: number) {
  return new Uint8Array(await readFile(new URL(`./fixtures/docx-table-background-position/position-background-table-${kind}-${position}.docx`, import.meta.url)));
}
function variant(input: Uint8Array, change: (xml: string) => string) {
  const entries = readZipArchiveEntries(input);
  entries.set("word/document.xml", encode(change(new TextDecoder().decode(entries.get("word/document.xml")!))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
function unshaded(input: Uint8Array) {
  return variant(input, xml => xml.replaceAll('<w:shd w:val="clear" w:fill="FFFF00" w:color="0000FF"/>', "").replaceAll('<w:highlight w:val="yellow"/>', ""));
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual}, expected ${expected}`);
}
async function check(input: Uint8Array, route: Route, height: number) {
  const pdf = await convert(input, route), plain = await convert(unshaded(input), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0).evaluateDisplayList(), control = plain.getPage(0).evaluateDisplayList();
  assert.deepEqual(page.glyphs.map(geometry), control.glyphs.map(geometry), "every glyph, font, baseline, width and color is unchanged");
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
  const paths = page.paths.filter(p => p.fillColor?.r === 1 && p.fillColor.g === 1 && p.fillColor.b === 0);
  assert.ok(paths.length > 0);
  assert.deepEqual(page.paths.filter(p => !paths.includes(p)), control.paths, "other paint is unchanged");
  const target = page.glyphs.slice(7, 12);
  const rects = paths.flatMap(p => p.segments.flatMap(s => s.kind === "rect" ? [s] : [])).sort((a, b) => a.x - b.x);
  assert.equal(rects.length, paths.length);
  // Backgrounds retain the logical origin; glyph paint adds a 0.1pt device offset.
  let right = target[0]!.matrix[4] - 0.1;
  for (const rect of rects) {
    close(rect.x, right, "continuous background");
    close(792 - rect.y - rect.height, 72, "background top");
    close(rect.height, height, "full portion height");
    right = rect.x + rect.width;
  }
  // Ordinary 12pt text completes the next portion on the device grid.
  const next = target[0]!.fontSize === 12 && target[0]!.baselineY === page.glyphs[0]!.baselineY
    ? Math.round((right + 0.1) * 10) / 10 : right + 0.1;
  close(next, page.glyphs[12]!.matrix[4], "background stops before the unshaded neighbor");
  close(right - rects[0]!.x, 37.992 * target[0]!.fontSize / 12, "background width");
  return page;
}
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of measurements)
for (const kind of ["shading", "highlight"])
if (route === "command" || route === "sync" || sample.position === -8 && kind === "shading")
it(`paints the full positioned table background (${route}, ${kind}, ${sample.position})`, async () => {
  const page = await check(await fixture(kind, sample.position), route, sample.bounds[3]! - sample.bounds[1]!);
  assert.equal(page.glyphs.length, sample.origins.length);
  page.glyphs.forEach((glyph, index) => {
    assert.equal(glyph.fontSize, 12);
    assert.equal(glyph.fontName, "LiberationSans");
    close(glyph.matrix[4], sample.origins[index]![0]!, `glyph ${index} reference x`, 0.15);
    close(792 - glyph.baselineY, sample.origins[index]![1]!, `glyph ${index} reference baseline`);
  });
});

// An independent size/offset control: Arial 18pt has 20.7pt layout height,
// and position +/-6 imports as +/-17%, adding 70 twips (3.5pt).
for (const route of ["command", "sync"] as const)
for (const kind of ["shading", "highlight"])
for (const position of [-6, 6]) it(`uses selected font metrics for 18pt position ${position} (${route}, ${kind})`, async () => {
  const input = variant(await fixture(kind, 8), xml => xml.replaceAll('<w:sz w:val="24"/>', '<w:sz w:val="36"/>').replaceAll('<w:position w:val="8"/>', `<w:position w:val="${position}"/>`));
  const page = await check(input, route, 24.2);
  for (const glyph of page.glyphs.slice(7, 12)) {
    assert.equal(glyph.fontSize, 18);
    close(glyph.baselineY - page.glyphs[0]!.baselineY, position > 0 ? 3.5 : -3.5, "18pt relative baseline");
  }
});

for (const route of ["command", "sync"] as const)
for (const script of ["baseline", "superscript", "subscript"] as const)
it(`preserves the table background with omitted position and ${script} (${route})`, async () => {
  for (const kind of ["shading", "highlight"]) {
    const input = variant(await fixture(kind, 0), xml => xml.replaceAll('<w:position w:val="0"/>', script === "baseline" ? "" : `<w:vertAlign w:val="${script}"/>`));
    const page = await check(input, route, 13.75);
    for (const glyph of page.glyphs.slice(7, 12)) {
      assert.equal(glyph.fontSize, script === "baseline" ? 12 : 7);
      close(glyph.baselineY - page.glyphs[0]!.baselineY, script === "superscript" ? 4.75 : script === "subscript" ? -1 : 0, "automatic script baseline");
    }
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage", "publication"] as const)
it(`keeps positioned table backgrounds bounded and atomic on ${failure} (${route})`, async t => {
  const input = await fixture("shading", -8);
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("existing PDF");
  let painted = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("1 1 0 rg")) {
      await this.prepare();
      painted = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("background storage failed");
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
    if (failure !== "input limit") assert.ok(painted, "background paint reached");
    if (failure === "none") assert.ok(opened > 0, "caller-owned spill storage used");
    assert.equal(scratch.size, 0, "temporary storage released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await backing.destroy(); }
});
