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
  return pdf.getPage(0).evaluateDisplayList();
}
const dots = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => path.dashArray?.length);
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
const font = (family: string, size: number) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;
const patterns = ["dotted", "dotDash", "dottedHeavy"] as const;

for (const route of ["command", "sync"] as const)
for (const [kind, family, size, singleOffset, heavyOffset, singleWidth, heavyWidth] of [
  ["body", "Arial", 12, 1.3, 1.3, 0.6, 1.3], ["body", "Calibri", 24, 2.4, 2.4, 2.3, 4.6],
  ["footnote", "Arial", 24, 2.6, 2.6, 1.3, 2.6], ["footnote", "Courier New", 24, 3.7, 3.7, 1.7, 3.3],
  ["endnote", "Times New Roman", 12, 1.4, 1.4, 0.7, 1.3], ["endnote", "Calibri", 12, 1.3, 1.2, 1.2, 2.3]
] as const)
it(`paints ${family} ${size}pt patterned portions in ${kind} (${route})`, async t => {
  const content = (underline: string) => run("Before ", font(family, size)) + run("HH\u00a0HH HH", font(family, size) + `<w:b/><w:i/><w:color w:val="0000FF"/><w:u w:val="${underline}" w:color="12ABCD"/>`) + run(" after", font(family, size));
  const single = await convert(fixture(kind, content("single")), route);
  for (const pattern of patterns)
  await t.test(`paints ${family} ${size}pt ${pattern} portions in ${kind} (${route})`, async () => {
    const actual = await convert(fixture(kind, content(pattern)), route);
    assert.deepEqual(layout(actual), layout(single));
    assert.equal(dots(actual).length, 3, "NBSP restarts the pattern; ordinary spaces are continuous");
    const width = pattern === "dottedHeavy" ? heavyWidth : singleWidth;
    const offset = pattern === "dottedHeavy" ? heavyOffset : singleOffset;
    const glyphs = actual.glyphs.filter(g => g.color.b === 1);
    for (const [index, path] of dots(actual).entries()) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x + 0.1 - glyphs[[0, 2, 3][index]!]!.matrix[4]) < 0.05);
      assert.ok(Math.abs(start.y - glyphs[0]!.baselineY + offset) < 0.001);
      assert.equal(path.strokeWidth, width);
      assert.deepEqual(path.dashArray, pattern === "dotDash" ? [4 * width, 2 * width, width, 2 * width].map(n => Math.round(n * 1e6) / 1e6) : [width]);
      assert.equal(path.dashPhase ?? 0, 0);
      assert.deepEqual(Object.values(path.strokeColor!).map(value => Math.round(value * 255)), [18, 171, 205]);
      assert.ok(end.x <= glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth + 0.05);
    }
  });
});

for (const route of ["command", "sync"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
it(`restarts patterned ${kind} underlines at wrapped lines (${route})`, async t => {
  const content = (underline: string) => run("HH HH HH HH HH HH HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`);
  const single = await convert(fixture(kind, content("single"), "", "", 4320), route);
  for (const pattern of patterns)
  await t.test(`restarts ${pattern} ${kind} underlines at wrapped lines (${route})`, async () => {
    const actual = await convert(fixture(kind, content(pattern), "", "", 4320), route);
    assert.deepEqual(layout(actual), layout(single));
    const lines = new Set(actual.glyphs.filter(g => g.unicode === "H").map(g => g.baselineY));
    assert.ok(lines.size > 1);
    assert.equal(dots(actual).length, lines.size);
    assert.ok(dots(actual).every(p => (p.dashPhase ?? 0) === 0));
  });
});

for (const pattern of patterns) {

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: top-down PDF points,
// 0.6pt ordinary / 1.3pt heavy strokes with butt caps and phase zero.
// Heavy widths use the unrounded font metrics, not twice the ordinary width.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [kind, left, right, top] of ([["body", 128.8, 163.4, 84.55], ["footnote", 135.45, 173.45, 718.75], ["endnote", 131.45, 169.45, 138]] as const).filter(([kind]) => route === "command" || route === "sync" || kind === (route === "file" ? "body" : "footnote")))
it(`renders supplied ${pattern} ${kind} underlines (${route})`, async () => {
  const input = (style: string) => readFile(new URL(pattern === "dottedHeavy"
    ? `./fixtures/docx-dottedheavy-underline/underline-heavy-next-${kind}-${style}.docx`
    : style === "dotDash"
    ? `./fixtures/docx-dotdash-underline/underline-more-next-${kind}-${style}.docx`
    : `./fixtures/docx-dotted-underline/underline-pattern-next-${kind}-${style}.docx`, import.meta.url));
  const actual = await convert(await input(pattern), route), single = await convert(await input("single"), route);
  assert.deepEqual(layout(actual), layout(single));
  assert.equal(dots(actual).length, 1);
  const path = dots(actual)[0]!, [start, end] = path.segments;
  assert.ok(start?.kind === "move" && end?.kind === "line");
  assert.ok(Math.abs(start.x - left) < 0.2);
  assert.ok(Math.abs(end.x - right) < 0.2);
  assert.ok(Math.abs(792 - start.y - top) < 0.1);
  assert.equal(start.y, end.y);
  assert.equal(path.strokeWidth, pattern === "dottedHeavy" ? 1.3 : 0.6);
  assert.deepEqual(path.dashArray, pattern === "dotDash" ? [2.4, 1.2, 0.6, 1.2] : [pattern === "dottedHeavy" ? 1.3 : 0.6]);
  assert.equal(path.dashPhase ?? 0, 0);
  assert.equal(path.lineCap ?? 0, 0);
  assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
  assert.deepEqual(actual.paths.filter(p => !p.dashArray?.length), single.paths.filter(p => p.strokeWidth !== 0.6), "note separators stay solid");
});

for (const route of ["command", "sync"] as const) {
  for (const [kind, inheritance] of [
    ["body", "character"], ["body", "paragraph"], ["body", "defaults"], ["body", "reset"],
    ["footnote", "character"], ["footnote", "defaults"], ["endnote", "paragraph"], ["endnote", "reset"]
  ] as const)
  it(`resolves ${inheritance} ${pattern} inheritance in ${kind} (${route})`, async () => {
    const properties = `<w:u w:val="${pattern}"/>`;
    const definitions = inheritance === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Base"><w:rPr>${properties}</w:rPr></w:style><w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Target"><w:basedOn w:val="Base"/></w:style>`;
    const paragraph = inheritance === "paragraph" ? '<w:pStyle w:val="Target"/>' : "";
    const selected = inheritance === "character" || inheritance === "reset" ? '<w:rStyle w:val="Target"/>' : "";
    const actual = await convert(fixture(kind, run("HH HH", font("Arial", 12) + selected + (inheritance === "reset" ? '<w:u w:val="none"/>' : "")) + run("plain", '<w:u w:val="none"/>'), definitions, paragraph), route);
    assert.equal(dots(actual).length, inheritance === "reset" ? 0 : 1);
  });
}

for (const kind of ["body", "footnote", "endnote"] as const)
for (const failure of ["input limit", "output limit", "cancellation", "unsupported"] as const)
it(`keeps ${pattern} ${kind} input and sentinel output intact on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, run("HH HH", `<w:u w:val="${failure === "unsupported" ? "longDash" : pattern}"/>`)), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) { await close.call(this); closed.add(this); });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) { used.add(this); assert.ok(size <= 16384); return read.call(this, position, size); });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) { used.add(this); assert.ok(bytes.length <= 16384); return write.call(this, position, bytes); });
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let painted = false;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes("] 0 d")) { painted = true; controller.abort(); }
    await append.call(this, value);
  });
  let stderr = "";
  const execute = async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: input.length - 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
  });
  if (failure === "unsupported") { assert.equal((await execute()).exitCode, 1); assert.ok(stderr.includes("Unsupported DOCX run underline")); }
  else await assert.rejects(execute, failure === "cancellation" ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
  if (failure === "cancellation") assert.ok(painted);
  for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});

}

for (const route of ["command", "sync"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
it(`keeps patterned ${kind} scripts independent of underline and color (${route})`, async t => {
  const content = (underline: string) => ["baseline", "superscript", "subscript"].map(script =>
    run("HH HH", font("Arial", 12) + `<w:vertAlign w:val="${script}"/><w:u w:val="${underline}" w:color="FFFFFF"/>`)
    + run("plain", font("Arial", 12) + '<w:u w:val="none"/>')).join("");
  const single = await convert(fixture(kind, content("single")), route);
  for (const pattern of patterns)
  await t.test(`keeps ${pattern} ${kind} scripts independent of underline and color (${route})`, async () => {
    const actual = await convert(fixture(kind, content(pattern)), route);
    assert.deepEqual(layout(actual), layout(single));
    assert.equal(dots(actual).length, 3);
    assert.ok(dots(actual).every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 1 && path.strokeColor.b === 1));
    assert.deepEqual(dots(actual).map(path => path.strokeWidth), pattern === "dottedHeavy" ? [1.3, 0.8, 0.8] : [0.6, 0.4, 0.4]);
    assert.deepEqual(actual.glyphs.filter(g => g.unicode === "H").map(g => g.fontSize), [12, 12, 12, 12, 7, 7, 7, 7, 7, 7, 7, 7]);
  });
});

for (const route of ["command", "sync"] as const)
it(`scopes underline patterns independently of other decorations (${route})`, async t => {
  const content = (underline: string) => ["single", "double", "words", "wave", underline, "none"].map(style =>
    run("HHHH", font("Arial", 12) + `<w:u w:val="${style}"/><w:strike/>`) + run("plain", font("Arial", 12))).join("");
  const single = await convert(fixture("body", content("single")), route);
  for (const pattern of patterns)
  await t.test(`scopes the ${pattern} pattern independently of other decorations (${route})`, async () => {
    const actual = await convert(fixture("body", content(pattern)), route);
    assert.deepEqual(layout(actual), layout(single));
    assert.equal(dots(actual).length, 1);
    const dotted = dots(actual)[0]!;
    const geometry = (display: typeof actual) => display.paths.map(path => ({...path, segments: path.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) => [key, typeof value === "number" ? Math.round(value * 1e6) / 1e6 : value]))), dashArray: undefined, dashPhase: undefined, lineCap: undefined})).sort((a, b) => JSON.stringify(a.segments).localeCompare(JSON.stringify(b.segments)));
    const [start, end] = dotted.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    const selected = single.paths.filter(path => {
      const [left, right] = path.segments;
      return left?.kind === "move" && right?.kind === "line" && Math.abs(left.y - start.y) < 0.000001
        && left.x >= start.x - 0.000001 && right.x <= end.x + 0.000001;
    });
    assert.ok(selected.length > 0);
    assert.ok(Math.abs(selected.reduce((width, path) => {
      const [left, right] = path.segments;
      assert.ok(left?.kind === "move" && right?.kind === "line");
      return width + right.x - left.x;
    }, 0) - (end.x - start.x)) < 0.000001, "the pattern covers the same selected width as the solid portions");
    assert.deepEqual(geometry({...actual, paths: actual.paths.filter(path => path !== dotted)}), geometry({...single, paths: single.paths.filter(path => !selected.includes(path))}), "other decorations stay unchanged");
    assert.ok(dotted.segments.every(segment => segment.kind === "move" || segment.kind === "line"));
  });
});
