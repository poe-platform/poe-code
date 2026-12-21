import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {runSofficeFileCli} from "./index.js";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import alignment from "./fixtures/docx-nbsp-tracking/table-alignment.json" with {type: "json"};
import negative from "./fixtures/docx-nbsp-tracking/table-negative-portions.json" with {type: "json"};
import positiveAlignment from "./fixtures/docx-nbsp-tracking/table-positive-alignment.json" with {type: "json"};
import positive from "./fixtures/docx-nbsp-tracking/table-positive-portions.json" with {type: "json"};
import reference from "./fixtures/docx-nbsp-tracking/table-portions.json" with {type: "json"};

// Recorded converter 2.7.2 / LibreOfficeDev 24.8.8 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Explanatory core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: itrform2.cxx SwBlankPortion,
// porexp.cxx GetExpText/Format, fntcache.cxx GetTextSize and porrst.cxx
// SwKernPortion::FormatEOL. The negative recordings include every glyph and
// the following body paragraph; 8/18pt cases also check device-state resets.
// No live reference runtime.
const source = await readFile(new URL("./fixtures/docx-nbsp-tracking/table.docx", import.meta.url));
function fixture(xml: string) {
  const entries = readZipArchiveEntries(source);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(xml: string, route: "command" | "sync") {
  const input = fixture(xml), original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
// Recorded zero-tracking controls: only right-aligned NBSP differs from the
// ordinary-space alignment width. Compare every visible glyph, including the
// following body paragraph, against the same WASM recording as the portions.
for (const route of ["command", "sync"] as const)
for (const sample of alignment.cells)
it(`aligns measured table portions ${JSON.stringify(sample.text)} ${sample.alignment} (${route})`, async () => {
  const xml = alignment.xml.replace('w:val="right"', `w:val="${sample.alignment}"`).replace("HH\u00a0HH", sample.text);
  const glyphs = (await convert(xml, route)).filter(glyph => glyph.unicode.trim());
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "HHHH" + alignment.body.text);
  for (const [index, glyph] of glyphs.entries()) {
    const cell = index < 4, x = cell ? sample.x[index]! : alignment.body.x[index - 4]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `glyph ${index} x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(glyph.baselineY - (cell ? sample.y : alignment.body.y)) < 0.002);
    assert.equal(glyph.fontSize, cell ? 8 : 12);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

for (const route of ["command", "sync"] as const)
// The positive matrix includes -40/-20/0 controls for Arial, Times and Courier.
// Courier's final pair detects device state leaking through the hard blank;
// checking only the first glyph after it would miss that error.
for (const sample of [...reference, ...negative, ...positive])
it(`rounds only table hard-blank portions: ${sample.name} (${route})`, async () => {
  const glyphs = await convert(sample.xml, route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const {text, x, y} = sample.glyphs[index]!;
    assert.equal(glyph.unicode, text);
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002, `glyph ${index} x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(glyph.baselineY - y) < 0.002, `glyph ${index} y=${glyph.baselineY}, expected ${y}`);
    const cell = index < sample.cellLength;
    assert.equal(glyph.fontSize, cell ? sample.size : 12);
    assert.equal(glyph.fontName.split("+").at(-1), cell ? sample.font : "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

// Actual WASM recordings cover all glyphs at 8/12/18pt, +20/+40twips,
// three fonts and all alignments. The following paragraph detects width or
// font-state leakage. Coordinates are PDF points, rounded only to six decimals.
for (const route of ["command", "sync"] as const)
for (const sample of positiveAlignment.samples)
for (const [alignmentIndex, alignment] of ["left", "center", "right"].entries())
it(`aligns completed positive hard-blank portions: ${sample.name} ${alignment} (${route})`, async () => {
  const glyphs = await convert(sample.xml.replace('w:val="left"', `w:val="${alignment}"`), route);
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "HH\u00a0HH" + positiveAlignment.body.text);
  for (const [index, glyph] of glyphs.entries()) {
    const cell = index < 5, x = cell ? sample.x[alignmentIndex]![index]! : positiveAlignment.body.x[index - 5]!;
    assert.ok(Math.abs(glyph.matrix[4] - x) < 0.0001, `glyph ${index} x=${glyph.matrix[4]}, expected ${x}`);
    assert.ok(Math.abs(glyph.baselineY - (cell ? sample.y : sample.bodyY)) < 0.0001);
    assert.equal(glyph.fontSize, cell ? sample.size : 12);
    assert.equal(glyph.fontName.split("+").at(-1), cell ? sample.font : "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    if (cell) assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4]
      - sample.x[0]![index]! + sample.x[0]![0]!) < 0.0001, "relative glyph positions");
  }
});

// Recorded first origins from the same WASM matrix as the left paint samples.
const trackedAlignment = [
  ["s8-k-20-left", [222.55, 355.05]],
  ["nbsp--40-left", [222.7, 355.35]],
  ["s12-k-20-left", [216.2, 342.3]],
  ["s12-k-40-left", [216.7, 343.3]],
  ["s18-k-20-left", [206.7, 323.35]],
  ["s18-k-40-left", [207.2, 324.35]]
] as const;
for (const route of ["command", "sync"] as const)
for (const [name, origins] of trackedAlignment)
for (const [index, alignment] of ["center", "right"].entries())
it(`aligns the first glyph and preserves relative portions: ${name} ${alignment} (${route})`, async () => {
  const sample = negative.find(sample => sample.name === name)!;
  const glyphs = await convert(sample.xml.replace('w:val="left"', `w:val="${alignment}"`), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - origins[index]!) < 0.0001);
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!, cell = i < sample.cellLength;
    const shift = cell ? origins[index]! - sample.glyphs[0]!.x : 0;
    assert.equal(glyph.unicode, expected.text);
    assert.ok(Math.abs(glyph.matrix[4] - shift - expected.x) < 0.002);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.002);
    assert.equal(glyph.fontSize, cell ? sample.size : 12);
    assert.equal(glyph.fontName.split("+").at(-1), "LiberationSans");
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  }
});

for (const route of ["command", "sync"] as const)
for (const sample of [reference.find(sample => sample.name === "table-nbsp-12")!, ...negative.filter(sample => sample.name.startsWith("s12-")), ...positive.filter(sample => sample.name.endsWith("-k20")),
  ...positiveAlignment.samples.map(sample => ({...sample, xml: sample.xml.replace('w:val="left"', 'w:val="right"')}))])
it(`keeps table portion widths across identical XML runs and UTF-8 chunks: ${sample.name} (${route})`, async t => {
  const whole = await convert(sample.xml, route);
  const table = RetainedOfficeBlocks.prototype.table;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "table", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof table>) {
    const retained = await table.call(this, ...args);
    if (!retained?.paragraphs) return retained;
    const paragraphs = retained.paragraphs.bind(retained);
    return {...retained, async *paragraphs(...args: Parameters<typeof paragraphs>) {
      for await (const paragraph of paragraphs(...args)) yield {...paragraph, text: (async function*() {
        for await (const bytes of paragraph.text) for (const byte of bytes) {chunks++; yield Uint8Array.of(byte);}
      })()};
    }};
  });
  const properties = sample.xml.slice(sample.xml.indexOf("<w:rPr>"), sample.xml.indexOf("</w:rPr>") + "</w:rPr>".length);
  const boundary = `</w:t></w:r><w:r>${properties}<w:t xml:space="preserve">`;
  const split = await convert(sample.xml.replace("HH\u00a0HH", `H${boundary}H${boundary}\u00a0${boundary}H${boundary}H`), route);
  if (route === "command") assert.ok(chunks > 5);
  assert.equal(split.length, whole.length);
  for (const [index, glyph] of split.entries()) {
    assert.equal(glyph.unicode, whole[index]!.unicode);
    assert.ok(Math.abs(glyph.matrix[4] - whole[index]!.matrix[4]) < 0.000001);
    assert.equal(glyph.baselineY, whole[index]!.baselineY);
    assert.equal(glyph.fontName, whole[index]!.fontName);
    assert.equal(glyph.fontSize, whole[index]!.fontSize);
    assert.deepEqual(glyph.color, whole[index]!.color);
  }
});

for (const route of ["command", "sync"] as const)
it(`keeps repeated table hard blanks and starts each line afresh (${route})`, async () => {
  const sample = reference[0]!;
  // Independent Arial hmtx portions at 12pt: blank 3.35, A 8, Z 7.35 points.
  const text = "A\u00a0\u00a0Z", expected = [90.1, 98.1, 101.45, 104.8];
  const glyphs = await convert(sample.xml.replace("A\u00a0Z", `${text}</w:t><w:br/><w:t xml:space="preserve">${text}`), route);
  assert.equal(glyphs.slice(0, 8).map(g => g.unicode).join(""), text + text);
  for (let index = 0; index < 8; index++) assert.ok(Math.abs(glyphs[index]!.matrix[4] - expected[index % 4]!) < 0.002);
  assert.ok(glyphs[0]!.baselineY > glyphs[4]!.baselineY);
});

for (const route of ["command", "sync"] as const)
for (const sample of [reference[0]!, positive.find(sample => sample.name === "font-Arial-12-left-k20")!])
it(`keeps a table hard-blank word on one line: ${sample.name} (${route})`, async () => {
  const text = sample.glyphs.slice(0, sample.cellLength).map(glyph => glyph.text).join("");
  const glyphs = await convert(sample.xml.replace(text, `Before ${text}`).replaceAll('w:w="6000"', 'w:w="1100"'), route);
  const lines = new Map<number, string>();
  for (const glyph of glyphs) lines.set(glyph.baselineY, (lines.get(glyph.baselineY) ?? "") + glyph.unicode);
  assert.deepEqual([...lines.values()], ["Before", text, "Second body paragraph."]);
  for (let index = 0; index < sample.cellLength; index++)
    assert.ok(Math.abs(glyphs[6 + index]!.matrix[4] - sample.glyphs[index]!.x) < 0.002);
});

const underlined = negative.find(sample => sample.name === "s12-k-40-left")!;
for (const [separator, sample] of [["\u00a0", {...underlined, name: "negative-double-underline", xml: underlined.xml.replace('w:val="none"', 'w:val="double"')}], ["\u00a0", reference[0]!], ["\u2011", reference[0]!], ["\u00a0", negative.find(sample => sample.name === "s12-k-40-left")!], ["\u00a0", {...positiveAlignment.samples[1]!, xml: positiveAlignment.samples[1]!.xml.replace('w:val="left"', 'w:val="right"')}]] as const)
for (const failure of ["none", "input limit", "output limit", "cancel", "storage", "cancel publication"] as const)
it(`bounds table portion storage and preserves atomic output on ${failure} (${sample.name}, U+${separator.codePointAt(0)!.toString(16)})`, async t => {
  const input = fixture(sample.xml.replaceAll("\u00a0", separator)), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "cancel publication") controller.abort();
      return backing.publish!(...args);
    },
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  let largestRead = 0, largestWrite = 0, injected = false;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 1000} : failure === "input limit" ? {maxInputBytes: 1} : {}
    });
    if (failure === "storage" || failure === "none") assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    else await assert.rejects(operation, failure.startsWith("cancel") ? {name: "AbortError"} : /limit/i);
    assert.equal(injected, failure !== "input limit");
    assert.equal(scratch.size, 0, "temporary handles released");
    assert.ok(largestRead <= 16384);
    assert.ok(largestWrite <= 16384);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
