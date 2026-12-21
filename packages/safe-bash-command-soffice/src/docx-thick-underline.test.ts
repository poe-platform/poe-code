import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedPdf } from "./retained-pdf-storage.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Story = "body" | "footnote" | "endnote";
type Route = "command" | "sync" | "file" | "async";
function fixture(kind: Story, content: string, definitions = "", paragraph = "", width = 12240) {
  const body = `<w:p><w:pPr>${paragraph}</w:pPr>${content}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body>${kind === "body" ? body : `<w:p>${run("Body", '<w:u w:val="none"/>')}<w:r><w:rPr><w:u w:val="none"/></w:rPr><w:${kind}Reference w:id="1"/></w:r></w:p>`}<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships>${kind === "body" ? "" : `<Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/>`}</Relationships>`,
    ...(kind === "body" ? {} : {[`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1">${body}</w:${kind}></w:${kind}s>`}),
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions.includes("<w:docDefaults>") ? "" : "<w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults>"}${definitions}</w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, route: Route) {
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
  return pdf.getPage(0).evaluateDisplayList();
}
const strokes = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => (path.strokeWidth ?? 0) > 0.5);
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
const font = (family: string, size: number) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;

const underline = "thick";
for (const route of ["command", "sync", "file", "async"] as const)
for (const kind of (["body", "footnote", "endnote"] as const).filter(kind => route === "command" || route === "sync" || kind === (route === "file" ? "body" : "footnote")))
it(`renders recorded ${kind} ${underline} (${route})`, async () => {
  const input = async (value: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-thick-underline/underline-more-next-${kind}-${value}.docx`, import.meta.url)));
  const actual = await convert(await input(underline), route), single = await convert(await input("single"), route);
  assert.deepEqual(layout(actual), layout(single));
  assert.equal(strokes(actual).length, 1);
  const path = strokes(actual)[0]!;
  assert.deepEqual(path.dashArray ?? [], []);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  assert.equal(path.dashPhase ?? 0, 0);
  assert.equal(path.lineCap ?? 0, 0);
  assert.equal(path.strokeWidth, 1.3);
  const start = path.segments[0]!, end = path.segments[1]!;
  assert.ok(start.kind === "move" && end.kind === "line");
  const expected = kind === "body" ? [128.8, 163.4, 84.55] : kind === "footnote" ? [135.45, 173.45, 718.75] : [131.45, 169.45, 138];
  assert.ok(Math.abs(start.x - expected[0]!) < 0.2);
  assert.ok(Math.abs(end.x - expected[1]!) < 0.2);
  assert.ok(Math.abs(start.y - (792 - expected[2]!)) < 0.2);
  assert.deepEqual(actual.paths.filter(p => (p.strokeWidth ?? 0) <= 0.5), single.paths.filter(p => Math.abs((p.strokeWidth ?? 0) - 0.6) >= 0.001), "note separator remains solid");
});

for (const route of ["command", "sync"] as const)
// Bold-italic faces: 720dpi descent-derived metrics for Liberation;
// DejaVu Sans uses its unrounded OpenType thickness and top-edge offset.
for (const [kind, family, size, width, offset] of [
  ["body", "Arial", 12, 1.3, 1.3], ["body", "Times New Roman", 24, 2.6, 2.7],
  ["footnote", "Arial", 24, 2.6, 2.6], ["footnote", "Courier New", 12, 1.7, 1.9], ["footnote", "DejaVu Sans", 24, 2.2, 1.1],
  ["endnote", "Times New Roman", 12, 1.3, 1.4], ["endnote", "Courier New", 24, 3.3, 3.7], ["endnote", "DejaVu Sans", 12, 1.1, 0.5]
] as const)
it(`paints ${family} ${size}pt ${kind} ${underline} portions (${route})`, async () => {
  const content = (value: string) => run("Before ", font(family, size)) + run("HH\u00a0HH HH", font(family, size) + `<w:u w:val="${value}" w:color="0080FF"/><w:b/><w:i/>`) + run(" after", font(family, size));
  const actual = await convert(fixture(kind, content(underline)), route), single = await convert(fixture(kind, content("single")), route);
  assert.deepEqual(layout(actual), layout(single));
  assert.equal(strokes(actual).length, 3);
  const solids = single.paths.filter(p => p.strokeColor?.b === 1 && p.strokeColor.r === 0);
  const solid = solids[0]!;
  assert.deepEqual(Object.values(solid.strokeColor!).map(n => Math.round(n * 255)), [0, 128, 255]);
  const portions = strokes(actual);
  const first = portions[0]!.segments[0]!, last = portions.at(-1)!.segments[1]!;
  assert.ok(first.kind === "move" && last.kind === "line");
  assert.ok(solid.segments[0]!.kind === "move" && solid.segments[1]!.kind === "line");
  const solidEnd = solids.at(-1)!.segments[1]!;
  assert.ok(solidEnd.kind === "line");
  // Isolated patterns use the local paint origin and retain their glyph spans.
  const firstGlyph = actual.glyphs[7]!, lastGlyph = actual.glyphs[14]!;
  const left = kind === "body" ? firstGlyph.matrix[4] : solid.segments[0]!.x;
  const right = kind === "body" ? lastGlyph.matrix[4] + lastGlyph.advanceWidth : solidEnd.x;
  assert.ok(Math.abs(first.x - left) < 0.002);
  assert.ok(Math.abs(last.x - right) < 0.002);
  for (const path of portions) {
    const start = path.segments[0]!;
    assert.ok(start.kind === "move");
    const glyph = actual.glyphs.find(g => g.unicode === "H")!;
    assert.ok(Math.abs(glyph.baselineY - start.y - offset) < 0.001, `offset ${glyph.baselineY - start.y}, expected ${offset}`);
    assert.deepEqual(path.dashArray ?? [], []);
    assert.equal(path.strokeWidth, width);
    assert.deepEqual(path.strokeColor, solid.strokeColor);
    assert.equal(path.dashPhase ?? 0, 0);
    assert.equal(path.lineCap ?? 0, 0);
  }
});
for (const route of ["command", "sync"] as const) {
  for (const [kind, inheritance] of [
    ["body", "character"], ["body", "paragraph"], ["body", "defaults"], ["body", "reset"],
    ["footnote", "character"], ["footnote", "defaults"], ["endnote", "paragraph"], ["endnote", "reset"]
  ] as const)
  it(`resolves ${inheritance} ${underline} inheritance in ${kind} (${route})`, async () => {
    const properties = `<w:u w:val="${underline}"/>`;
    const definitions = inheritance === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${properties}</w:rPr></w:style><w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Target"><w:name w:val="Target"/><w:basedOn w:val="Base"/></w:style>`;
    const paragraph = inheritance === "paragraph" ? '<w:pStyle w:val="Target"/>' : "";
    const selected = inheritance === "character" || inheritance === "reset" ? '<w:rStyle w:val="Target"/>' : "";
    const content = run("HH HH", font("Arial", 12) + selected + (inheritance === "reset" ? '<w:u w:val="none"/>' : "")) + run("plain", '<w:u w:val="none"/>');
    const actual = await convert(fixture(kind, content, definitions, paragraph), route);
    assert.equal(strokes(actual).length, inheritance === "reset" ? 0 : 1);
    assert.ok(actual.glyphs.filter(g => g.unicode === "H").every(g => g.fontSize === 12), "underline bits do not become superscript");
  });
  for (const kind of ["body", "footnote", "endnote"] as const)
  it(`restarts ${underline} only at wrapped ${kind} lines (${route})`, async () => {
    const content = (underline: string) => run("HH HH HH HH HH HH HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`);
    const actual = await convert(fixture(kind, content(underline), "", "", 4320), route);
    const single = await convert(fixture(kind, content("single"), "", "", 4320), route);
    assert.deepEqual(layout(actual), layout(single));
    const paths = strokes(actual);
    assert.ok(paths.length > 1);
    assert.equal(new Set(paths.map(p => p.segments[0]?.kind === "move" && p.segments[0].y)).size, paths.length);
  });
}

for (const kind of ["body", "footnote", "endnote"] as const)
for (const failure of ["input limit", "output limit", "storage", "cancellation"] as const)
for (const script of ["baseline", "superscript", "subscript"])
it(`keeps ${kind} ${script} ${underline} storage bounded and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, run("HH HH", `<w:u w:val="${underline}"/><w:vertAlign w:val="${script}"/>`)), previous = Uint8Array.of(1, 2, 3);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  let writes = 0;
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {
    await close.call(this);
    closed.add(this);
  });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    used.add(this);
    assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    used.add(this);
    assert.ok(bytes.length <= 16384);
    if (++writes === 8 && failure === "storage") throw new Error("Storage limit exceeded");
    return write.call(this, position, bytes);
  });
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let painted = 0;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes(" d\n") && ++painted === 1) controller.abort();
    await append.call(this, value);
  });
  const command = createSofficeCommand(failure === "input limit" ? {limits: {maxInputBytes: 1}} : failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  let stderr = "";
  const execute = async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  if (failure === "storage") { assert.equal((await execute()).exitCode, 1); assert.ok(stderr.includes("Storage limit exceeded")); }
  else await assert.rejects(execute, failure === "input limit" ? {message: "Input byte limit exceeded"} : failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  if (failure === "cancellation") assert.equal(painted, 1);
  if (failure !== "input limit") assert.ok(used.size > 0);
  for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});


for (const [kind, script] of [
  ["body", "baseline"], ["body", "superscript"], ["body", "subscript"],
  ["footnote", "superscript"], ["endnote", "subscript"]
] as const)
it(`keeps ${underline}, ${script}, horizontal scale independent in ${kind}`, async () => {
  for (const scale of [50, 600]) {
    const content = (underline: string) => run("HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/><w:vertAlign w:val="${script}"/><w:w w:val="${scale}"/>`);
    const actual = await convert(fixture(kind, content(underline)), "command");
    const single = await convert(fixture(kind, content("single")), "command");
    const sync = await convert(fixture(kind, content(underline)), "sync");
    assert.deepEqual(layout(actual), layout(single));
    const syncSingle = await convert(fixture(kind, content("single")), "sync");
    assert.deepEqual(layout(sync), layout(syncSingle));
    assert.equal(strokes(actual).length, 1);
    assert.ok(actual.glyphs.some(g => g.unicode === "H"), "scale must not turn glyphs into outlines");
    assert.deepEqual(strokes(actual).map(p => p.strokeWidth), strokes(sync).map(p => p.strokeWidth));
  }
});
