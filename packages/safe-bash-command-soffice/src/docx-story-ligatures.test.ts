import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {shapeDocxStory} from "./docx-story-bidi.js";
import type {DocxStoryPart} from "./docx-stories.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem,readFuseFile,writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments,toByteSource} from "safe-bash-contracts";
import {createSofficeCommand,runSofficeCliSync,createStoredZipArchive,readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/docx-story-ligatures/reference.json" with {type:"json"};

async function convert(input: Uint8Array, sync: boolean) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Actual LibreOffice WASM 24.8.8, Matbee 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Compare physical line order:
// source extraction order between body and page stories is preserved separately.
// Positions come from the reference PDF operators; float32 text traces can
// accumulate another 0.000108pt in the centered case.
for (const sync of [false, true]) for (const expected of reference)
it(`preserves recorded page-story ligatures (${expected.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-story-ligatures/${expected.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const pdf = await convert(input, sync);
  assert.equal(pdf.pageCount, expected.pages);
  const display = pdf.getPage(0).evaluateDisplayList(), all = display.glyphs;
  assert.equal(display.paths.length, expected.paths.length, "recorded decoration stroke count");
  for (const [i, path] of display.paths.entries()) {
    const wanted = expected.paths[i]!;
    assert.ok(Math.abs(path.strokeWidth! - wanted.width!) < 0.0001, "decoration thickness");
    assert.equal(path.segments.length, wanted.points.length);
    for (const [j, point] of path.segments.entries()) {
      assert.ok(point.kind === "move" || point.kind === "line");
      assert.ok(Math.abs(point.x - wanted.points[j]![0]!) < 0.0001, "decoration X");
      assert.ok(Math.abs(792 - point.y - wanted.points[j]![1]!) < 0.0001, "decoration Y");
    }
  }
  const body = expected.id.startsWith("body-");
  if (!body) {
    const visibleBody = all.filter(g => g.fontSize !== expected.glyphs[0]!.size);
    assert.equal(visibleBody.map(g => g.unicode).join(""), "Body");
    assert.ok(visibleBody.every(g => Math.abs(792-g.baselineY-expected.bodyBaseline!)<0.0001));
  }
  const glyphs = all.filter(g => body || g.fontSize === expected.glyphs[0]!.size).sort((a,b) => b.baselineY-a.baselineY || a.matrix[4]-b.matrix[4]);
  assert.deepEqual(glyphs.map(g => g.unicode), expected.glyphs.map(g => g.text));
  for (const [i, glyph] of glyphs.entries()) {
    const wanted = expected.glyphs[i]!;
    assert.equal(glyph.fontName.replace("-Regular", ""), wanted.font);
    assert.equal(glyph.fontSize, wanted.size);
    // Plain controls retain recorded source positions. Their existing pair
    // kerning/tracking paint residuals are separate from ligature admission.
    const x = expected.baselineX?.[sync ? "sync" : "command"][i] ?? wanted.x;
    assert.ok(Math.abs(glyph.matrix[4]-x)<0.0001, `glyph ${i} X ${glyph.matrix[4]} != ${x}`);
    assert.ok(Math.abs(792-glyph.baselineY-wanted.y)<0.0001, `glyph ${i} baseline ${792-glyph.baselineY} != ${wanted.y}`);
  }
});

it("keeps story shaping qualified by real substitution, host and authored boundaries", () => {
  const signal = new AbortController().signal;
  const parts: DocxStoryPart<never>[] = [{alignment: "left"}, {text: "office", size: 24, fontFamily: "Carlito", autoKerning: false}];
  assert.equal(shapeDocxStory(parts, 432, 792, signal), undefined, "other story hosts retain the plain path");
  const shaped = shapeDocxStory(parts, 432, 792, signal, true)!;
  assert.deepEqual(shaped[0]!.shaped!.glyphs.map(g => g.unicode), ["o", "ffi", "c", "e"]);
  for (const run of [{text: "avatar"}, {fontFamily: "Arial" as const}, {characterSpacing: -1}, {characterSpacing: 1}, {text: "of\tfice"}, {smallCaps: true}])
    assert.equal(shapeDocxStory([parts[0]!, {...parts[1]!, ...run}], 432, 792, signal, true), undefined);
  const split: DocxStoryPart<never>[] = [parts[0]!, {text: "of", size: 24, fontFamily: "Carlito"}, {text: "fice", size: 24, fontFamily: "Carlito", bold: true}];
  const glyphs = shapeDocxStory(split, 432, 792, signal, true)![0]!.shaped!.glyphs;
  assert.deepEqual(glyphs.map(g => g.unicode), ["o", "f", "fi", "c", "e"], "a genuine face boundary stays intact");
  assert.equal(shapeDocxStory([parts[0]!, parts[1]!, {field: "PAGE"}], 432, 792, signal, true), undefined);
  assert.throws(() => shapeDocxStory(parts, 432, 792, AbortSignal.abort(), true), {name: "AbortError"});
  assert.throws(() => shapeDocxStory(parts, 432, 1, signal, true), /does not fit/);
  assert.equal(shapeDocxStory([parts[0]!, {text: "office ".repeat(9400)}], 432, 792, signal, true), undefined, "oversized Western text keeps its plain fallback");
  assert.equal(shapeDocxStory([parts[0]!, ...Array.from({length: 65537}, () => ({text: ""})), parts[1]!], 432, 792, signal, true), undefined);
});

for (const sync of [false, true])
it(`retains successful oversized plain page stories (sync ${sync})`, async () => {
  const input = await readFile(new URL("./fixtures/docx-story-ligatures/header-Calibri-kern-off.docx", import.meta.url));
  const entries = readZipArchiveEntries(input), text = "office ".repeat(9400).trimEnd();
  const xml = new TextDecoder().decode(entries.get("word/header1.xml")!)
    .replace("staff often left office fluff", text).replace('<w:sz w:val="48"/>', '<w:sz w:val="2"/><w:w w:val="1"/>');
  entries.set("word/header1.xml", new TextEncoder().encode(xml));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)), sync);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.fontSize !== 11);
  const actual = glyphs.map(g => g.unicode).join("");
  assert.equal(actual.length, text.length);
  assert.ok(actual === text, "complete oversized story text");
  assert.ok(glyphs.every(g => g.unicode.length === 1), "existing oversized fallback remains plain");
});

for (const failure of ["none", "limit", "cancel"] as const)
it(`keeps shaped story IO bounded and output atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-story-ligatures/header-Calibri-kern-off.docx", import.meta.url)));
  const padded = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", padded); await writeFuseFile(fs, "/input.pdf", previous);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    let writes = 0;
    fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
    fs.write = async (...args) => {assert.ok(args[3].length <= 16384); writes++; return write(...args);};
    const publish = fs.publish!.bind(fs);
    if (failure === "cancel") fs.publish = async (...args) => {controller.abort(); return publish(...args);};
    const run = async () => createSofficeCommand({limits: failure === "limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "none") assert.equal((await run()).exitCode, 0);
    else await assert.rejects(run, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    fs.read = read; fs.write = write;
    assert.ok(writes > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), padded);
    if (failure === "none") assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.some(g => g.unicode === "ffi"));
    else assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally {await fs.destroy();}
});
