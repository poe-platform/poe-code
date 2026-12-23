import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Story = "body" | "footnote" | "endnote";
type Route = "command" | "sync" | "file" | "async";
function fixture(kind: Story, content: string, definitions = "", paragraph = "", width = 12240) {
  const body = `<w:p><w:pPr>${paragraph}</w:pPr>${content}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body>${kind === "body" ? body : `<w:p>${run("Body", '<w:u w:val="none"/><w:eastAsianLayout w:vert="0"/>')}<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships>${kind === "body" ? "" : `<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>`}</Relationships>`,
    ...(kind === "body" ? {} : {[`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1">${body}</w:${kind}></w:${kind}s>`}),
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, route: Route) {
  input = new Uint8Array(input);
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  await fs.destroy();
  return display;
}
import measurements from "./fixtures/docx-character-rotation/metrics.json" with {type: "json"};

// Recorded LibreOffice WASM 24.8.8 character origins in top-left page coordinates.
for (const route of ["command", "sync"] as const)
for (const sample of measurements)
it(`preserves character rotation and line reservation: ${sample.file} (${route})`, async () => {
  const input = await readFile(new URL(`./fixtures/docx-character-rotation/${sample.file}`, import.meta.url));
  const actual = await convert(input, route);
  const expected = sample.spans.flatMap(span => Array.from(span.text, (text, i) => ({text, size: span.size, direction: span.dir, origin: span.origins[i]!})));
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  for (const [i, glyph] of actual.glyphs.entries()) {
    const reference = expected[i]!;
    assert.equal(glyph.fontSize, reference.size);
    assert.ok(Math.abs(glyph.matrix[0] - reference.direction[0]!) < 0.001 && Math.abs(glyph.matrix[1] + reference.direction[1]!) < 0.001, `${i} ${glyph.unicode}: direction ${glyph.matrix}`);
    assert.ok(Math.abs(glyph.matrix[4] - reference.origin[0]!) < 0.2, `${i} ${glyph.unicode}: x ${glyph.matrix[4]}, expected ${reference.origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - reference.origin[1]!) < 0.1, `${i} ${glyph.unicode}: y ${792-glyph.baselineY}, expected ${reference.origin[1]}`);
  }
});

const vertical = '<w:eastAsianLayout w:vert="1"/>';
const flat = '<w:eastAsianLayout w:vert="0"/>';
const font = (size: number) => `<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/>`;
const geometry = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => [g.unicode, g.fontSize, g.matrix, g.baselineY]);
for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote", "endnote"] as const)
it(`inherits omitted rotation and preserves explicit resets and source order (${story}, ${route})`, async () => {
  const definitions = `<w:docDefaults><w:rPrDefault><w:rPr>${font(12)}</w:rPr></w:rPrDefault></w:docDefaults>`
    + `<w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${vertical}</w:rPr></w:style>`
    + '<w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/><w:rPr><w:eastAsianLayout w:id="1"/></w:rPr></w:style>';
  const styled = '<w:rStyle w:val="Child"/>';
  const content = (inherited: boolean) => run("Before ") + run("Ab12", inherited ? styled : vertical)
    + run(" after") + run(" Reset", inherited ? styled + flat : flat)
    + run(" Omitted", inherited ? styled + '<w:eastAsianLayout/>' : vertical)
    + run(" Id", inherited ? styled + '<w:eastAsianLayout w:id="1"/>' : vertical)
    + run(" Combine", inherited ? styled + '<w:eastAsianLayout w:combine="0"/>' : '<w:eastAsianLayout w:vert="1" w:combine="0"/>')
    + run(" Brackets", inherited ? styled + '<w:eastAsianLayout w:combineBrackets="none"/>' : '<w:eastAsianLayout w:vert="1" w:combineBrackets="none"/>')
    + run(" Compressed", inherited ? styled + '<w:eastAsianLayout w:vertCompress="0"/>' : flat);
  const actual = await convert(fixture(story, content(true), definitions), route);
  const direct = await convert(fixture(story, content(false), definitions), route);
  assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.fontSize, g.matrix.slice(0, 4)]), direct.glyphs.map(g => [g.unicode, g.fontSize, g.matrix.slice(0, 4)]));
  // Named and direct runs can split differently; PDF origins round to twips.
  for (const [index, glyph] of actual.glyphs.entries()) {
    const expected = direct.glyphs[index]!;
    for (const axis of [4, 5]) assert.ok(Math.abs(glyph.matrix[axis]! - expected.matrix[axis]!) < 0.05);
    assert.ok(Math.abs(glyph.baselineY - expected.baselineY) < 0.05);
  }
  assert.ok(actual.glyphs.map(g => g.unicode).join("").endsWith("Before Ab12 after Reset Omitted Id Combine Brackets Compressed"));
  assert.equal(actual.glyphs.filter(g => g.matrix[0] === 0 && g.matrix[1] === 1).map(g => g.unicode).join(""), "Ab12 Omitted Id Combine Brackets");
});
for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote", "endnote"] as const)
for (const size of [8, 24]) it(`keeps ${size}pt rotated glyphs, color, bold and following text (${story}, ${route})`, async () => {
  const content = run("Before ", font(12)) + run("Ab12", font(size) + vertical + '<w:b/><w:color w:val="FF0000"/>') + run(" after", font(12));
  const actual = await convert(fixture(story, content), route);
  const rotated = actual.glyphs.filter(g => g.matrix[0] === 0);
  assert.equal(rotated.map(g => g.unicode).join(""), "Ab12");
  assert.ok(rotated.every(g => g.fontSize === size && g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
  assert.ok(rotated.every(g => Math.abs(g.matrix[4] - rotated[0]!.matrix[4]) < 0.000001));
  assert.ok(rotated.slice(1).every((g, i) => g.baselineY > rotated[i]!.baselineY));
  const after = actual.glyphs.slice(-6);
  assert.ok(after.every(g => g.matrix[0] === 1 && g.fontSize === 12 && g.color.r === 0));
});
for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote", "endnote"] as const)
it(`wraps complete rotated portions at narrow boundaries (${story}, ${route})`, async () => {
  const actual = await convert(fixture(story, run("WWWW ", font(12)) + run("Ab12", font(12) + vertical) + run(" tail tail tail", font(12)), "", "", 4100), route);
  const rotated = actual.glyphs.filter(g => g.matrix[0] === 0);
  assert.equal(rotated.map(g => g.unicode).join(""), "Ab12");
  assert.ok(rotated.every(g => Math.abs(g.matrix[4] - rotated[0]!.matrix[4]) < 0.000001));
  assert.ok(actual.glyphs.every(g => g.bbox[0] >= 71 && g.bbox[2] < 134));
  assert.ok(new Set(actual.glyphs.filter(g => g.matrix[0] === 1).map(g => g.baselineY)).size > 1);
});
for (const story of ["body", "footnote", "endnote"] as const)
for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps rotated ${story} source and sentinel output intact on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(story, run("Ab12", font(12) + vertical)), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) { await close.call(this); closed.add(this); });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) { used.add(this); assert.ok(size <= 16384); return read.call(this, position, size); });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) { used.add(this); assert.ok(bytes.length <= 16384); return write.call(this, position, bytes); });
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let painted = false;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes("0 1 -1 0")) { painted = true; controller.abort(); }
    await append.call(this, value);
  });
  try {
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancellation" ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    if (failure === "cancellation") assert.ok(painted);
    for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote", "endnote"] as const)
it(`keeps rotation across adjacent text fragments and interior spaces (${story}, ${route})`, async () => {
  const properties = font(12) + vertical;
  const whole = await convert(fixture(story, run("Before ", font(12)) + run("Ab 12", properties) + run(" after", font(12))), route);
  const fragmented = await convert(fixture(story, run("Before ", font(12)) + `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">Ab </w:t><w:t>12</w:t></w:r>` + run(" after", font(12))), route);
  assert.deepEqual(geometry(fragmented), geometry(whole));
  assert.equal(whole.glyphs.filter(g => g.matrix[0] === 0).map(g => g.unicode).join(""), "Ab 12");
});
for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote", "endnote"] as const)
it(`preserves rotation with automatic kerning (${story}, ${route})`, async () => {
  const actual = await convert(fixture(story, run("Before ", font(12)) + run("AV12", font(12) + vertical + '<w:kern w:val="2"/>') + run(" after", font(12))), route);
  assert.equal(actual.glyphs.filter(g => g.matrix[0] === 0).map(g => g.unicode).join(""), "AV12");
});

for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote", "endnote"] as const)
for (const source of ["document defaults", "paragraph style"] as const)
it(`resolves rotation from ${source} (${story}, ${route})`, async () => {
  const defaults = (properties: string) => `<w:docDefaults><w:rPrDefault><w:rPr>${font(12)}${properties}</w:rPr></w:rPrDefault></w:docDefaults>`;
  const definitions = source === "document defaults" ? defaults(vertical) : defaults("")
    + `<w:style w:type="paragraph" w:styleId="Base"><w:rPr>${vertical}</w:rPr></w:style>`
    + '<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  const marker = story === "body" ? "" : `<w:r><w:rPr>${flat}</w:rPr><w:${story}Ref/></w:r>`;
  const actual = await convert(fixture(story, marker + run("Before ", flat) + run("Ab12") + run(" after", flat), definitions, source === "paragraph style" ? '<w:pStyle w:val="Child"/>' : ""), route);
  const direct = await convert(fixture(story, marker + run("Before ", flat) + run("Ab12", vertical) + run(" after", flat), defaults("")), route);
  assert.deepEqual(geometry(actual), geometry(direct));
});

for (const route of ["command", "sync"] as const)
for (const story of ["body", "footnote"] as const)
for (const shaped of [false, true]) it(`rotates underline and highlight with glyphs (${story}, ${route}, shaped ${shaped})`, async () => {
  const actual = await convert(fixture(story, run("Ab12", font(12) + vertical + '<w:u w:val="single"/><w:highlight w:val="yellow"/>' + (shaped ? '<w:kern w:val="2"/>' : ""))), route);
  assert.equal(actual.glyphs.filter(g => g.matrix[0] === 0).map(g => g.unicode).join(""), "Ab12");
  const strokes = actual.paths.filter(p => p.strokeWidth && p.strokeWidth < 1 && p.segments[0]?.kind === "move");
  assert.ok(strokes.length);
  for (const path of strokes) {
    const first = path.segments[0], last = path.segments.at(-1);
    assert.ok(first?.kind === "move" && last?.kind === "line");
    assert.ok(Math.abs(first.x - last.x) < 0.001, "rotated underline is vertical");
  }
});
