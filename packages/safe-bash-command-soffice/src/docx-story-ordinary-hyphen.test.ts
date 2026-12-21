import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { DocxStoryContent, DocxStoryLines, renderDocxStory } from "./docx-stories.js";
import { docxRunFont } from "./docx-run-font.js";
import reference from "./fixtures/docx-story-ordinary-hyphen/reference.json" with {type: "json"};

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: four stories at Courier 85pt,
// Arial 75pt and Times 70pt. Original inputs include the following Reset.
// The retained endnote's first label has a separate font/1pt discrepancy;
// only the blue target paragraphs are compared, not whole-page parity.
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync") {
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
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" || route === "async" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.color.b > g.color.r);
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"] as const) for (const sample of reference)
it(`fits ordinary hyphens in ${sample.story}, ${sample.font} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-ordinary-hyphen/${sample.file}`, import.meta.url)));
  const glyphs = await convert(input, route), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.lines);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontSize, 12);
    for (const [value, expected] of [[glyph.color.r, 0x34], [glyph.color.g, 0x66], [glyph.color.b, 0xa3]])
      assert.ok(Math.abs(value! - expected! / 255) < 0.001);
    assert.equal(glyph.fontName.split("+").at(-1), sample.font === "Courier New" ? "LiberationMono" : sample.font === "Arial" ? "LiberationSans" : "LiberationSerif");
  }
});

for (const route of ["async", "file"] as const) it(`exports fitted ordinary story hyphens through ${route}`, async () => {
  const sample = reference.find(sample => sample.story === "endnote" && sample.font === "Arial")!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-ordinary-hyphen/${sample.file}`, import.meta.url)));
  const glyphs = await convert(input, route), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.lines);
});

for (const split of [false, true]) for (const text of ["Keep Alpha-Beta", "Keep Alpha--Beta", "Keep Alpha-\u200bBeta"])
it(`selects a fitted story boundary across chunks: ${text} (${split})`, () => {
  const content = new DocxStoryContent(85, 200), style = {size: 12, fontFamily: docxRunFont("Courier New")};
  for (const [index, char] of [...text].entries()) content.add(char, split ? {...style, color: index < 11 ? "ff0000" : "0000ff"} : style);
  content.endLine();
  content.add("Reset", style); content.endLine();
  const lines = renderDocxStory(content.parts, 85, 200, 1, 1);
  assert.deepEqual(lines.map(line => line.runs.map(run => "text" in run ? run.text : "").join("")),
    text.includes("--") ? ["Keep", "Alpha--Beta", "Reset"] : ["Keep Alpha-", "Beta", "Reset"]);
  assert.equal(content.parts.map(part => "text" in part ? part.text : "").join(""), text + "\nReset\n");
  if (split && text === "Keep Alpha-Beta") {
    assert.ok(lines[0]!.runs.every(run => "text" in run && run.color === "ff0000"));
    assert.ok(lines[1]!.runs.every(run => "text" in run && run.color === "0000ff"));
  }
});

it("keeps the physical story height bound with ordinary hyphen breaks", () => {
  const lines = new DocxStoryLines(85, 15);
  assert.throws(() => {lines.add("Keep Alpha-Beta", {size: 12, fontFamily: docxRunFont("Courier New")}); lines.endLine();}, /does not fit/);
});

for (const route of ["sync", "async"] as const) for (const story of ["header", "footer", "footnote", "endnote"])
it(`keeps hyphen styles through split XML runs and retained byte chunks (${story}, ${route})`, async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function*(this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.call(this, ...args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  const sample = reference.find(sample => sample.story === story && sample.font === "Courier New")!;
  const entries = readZipArchiveEntries(new Uint8Array(await readFile(new URL(`./fixtures/docx-story-ordinary-hyphen/${sample.file}`, import.meta.url))));
  for (const [name, bytes] of entries) if (name.endsWith(".xml")) {
    const xml = new TextDecoder().decode(bytes);
    if (!xml.includes("Keep Alpha-Beta")) continue;
    entries.set(name, new TextEncoder().encode(xml.replaceAll("Keep Alpha-Beta", 'Keep Alpha-</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="24"/><w:color w:val="0000FF"/></w:rPr><w:t>Beta')));
  }
  const input = createStoredZipArchive(Object.fromEntries(entries)), glyphs = await convert(input, route), lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], sample.lines);
  const suffixes = glyphs.filter(g => g.color.b === 1);
  assert.equal(suffixes.map(g => g.unicode).join(""), "BetaBeta");
  assert.ok(suffixes.every(g => g.color.r === 0 && g.color.g === 0 && g.fontSize === 12 && g.fontName.endsWith("LiberationMono")));
  const files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "docx", "--outdir", "/editable", "/input.docx"], files)).exitCode, 0);
  const retained = readZipArchiveEntries(files.get("/editable/input.docx")!);
  for (const [name, bytes] of entries) assert.deepEqual(retained.get(name), bytes);
});

for (const failure of ["input", "output", "cancel", "storage"] as const)
it(`keeps ordinary story hyphen output atomic and cleans up on ${failure}`, async t => {
  const sample = reference.find(sample => sample.story === "endnote" && sample.font === "Arial")!;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-ordinary-hyphen/${sample.file}`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  const write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "storage") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(async () => operation, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    if (failure !== "input") assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
