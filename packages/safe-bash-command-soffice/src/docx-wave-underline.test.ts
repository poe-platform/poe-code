import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import recordedScripts from "./fixtures/docx-script-wave-space/metrics.json" with {type: "json"};
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxWaveUnderline } from "./docx-font-height.js";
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
    "word/styles.xml": `<w:styles xmlns:w="${namespace}">${definitions}</w:styles>`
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
const waves = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => path.segments[1]?.kind === "cubic");
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
const font = (family: string, size: number) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: Arial 12pt HH HH
// in body, footnote and endnote: one 0.05pt stroke, 15 alternating curves,
// 2.6pt half-wavelength, first control point at the current point.
// Both renderers cover every story; file and async retain one adapter control each.
for (const route of ["command", "sync", "file", "async"] as const)
for (const kind of (["body", "footnote", "endnote"] as const).filter(kind => route === "command" || route === "sync" || kind === (route === "file" ? "body" : "footnote")))
it(`renders the recorded DOCX ${kind} wave (${route})`, async () => {
  const content = (underline: string) => run("Before ", font("Arial", 12)) + run("HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`) + run(" after", font("Arial", 12));
  const actual = await convert(fixture(kind, content("wave")), route);
  const single = await convert(fixture(kind, content("single")), route);
  assert.deepEqual(layout(actual), layout(single));
  assert.equal(waves(actual).length, 1, "ordinary spaces do not restart the wave");
  const path = waves(actual)[0]!, start = path.segments[0]!;
  assert.ok(start.kind === "move");
  const first = actual.glyphs.find(g => g.unicode === "H")!;
  assert.ok(Math.abs(start.x - first.matrix[4]) < 0.01);
  assert.ok(Math.abs(start.y - first.baselineY + 1.3) < 0.001);
  assert.equal(path.strokeWidth, 0.05);
  assert.equal(path.segments.length, 16);
  for (const [index, curve] of path.segments.slice(1).entries()) {
    assert.ok(curve.kind === "cubic");
    assert.ok(Math.abs(curve.x1 - start.x - index * 2.6) < 0.001);
    assert.ok(Math.abs(curve.y1 - start.y) < 0.001);
    assert.ok(Math.abs(curve.x2 - start.x - (index * 2 + 1) * 1.3) < 0.001);
    assert.ok(Math.abs(curve.y2 - start.y - (index % 2 ? -1.3 : 1.3)) < 0.001);
    assert.ok(Math.abs(curve.x - start.x - (index + 1) * 2.6) < 0.001);
    assert.ok(Math.abs(curve.y - start.y) < 0.001);
  }
});

// Keep each font/size and inheritance mechanism in both renderers;
// distribute their repeated story samples across body, footnote and endnote.
for (const route of ["command", "sync"] as const) {
  for (const [kind, family, size] of [
    ["body", "Arial", 12], ["footnote", "Arial", 24],
    ["endnote", "Times New Roman", 12], ["body", "Times New Roman", 24],
    ["footnote", "Courier New", 12], ["endnote", "Courier New", 24]
  ] as const) it(`keeps ${family} ${size}pt wave portions in ${kind} (${route})`, async () => {
    const content = (underline: string) => run("HH\u00a0HH HH", font(family, size) + `<w:u w:val="${underline}"/><w:b/><w:i/>`);
    const actual = await convert(fixture(kind, content("wave")), route);
    const single = await convert(fixture(kind, content("single")), route);
    assert.deepEqual(layout(actual), layout(single));
    assert.equal(waves(actual).length, 3, "NBSP is a separate painting portion; normal spaces are continuous");
    for (const [index, path] of waves(actual).entries()) {
      const start = path.segments[0]!, firstCurve = path.segments[1]!;
      assert.ok(start.kind === "move" && firstCurve.kind === "cubic");
      const first = actual.glyphs.filter(g => g.fontSize === size)[[0, 2, 3][index]!]!;
      assert.ok(Math.abs(start.x - first.matrix[4]) < 0.03);
      assert.ok(start.y < first.baselineY);
      assert.ok(firstCurve.y2 > start.y, "each portion restarts upwards");
      assert.equal(path.strokeWidth, 0.05);
    }
  });
  for (const [kind, inheritance] of [
    ["body", "character"], ["footnote", "paragraph"],
    ["endnote", "defaults"], ["body", "reset"]
  ] as const)
  it(`resolves ${inheritance} wave inheritance in ${kind} (${route})`, async () => {
    const properties = '<w:u w:val="wave"/>';
    const definitions = inheritance === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Base"><w:rPr>${properties}</w:rPr></w:style><w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Target"><w:basedOn w:val="Base"/></w:style>`;
    const paragraph = inheritance === "paragraph" ? '<w:pStyle w:val="Target"/>' : "";
    const selected = inheritance === "character" || inheritance === "reset" ? '<w:rStyle w:val="Target"/>' : "";
    const content = run("HH HH", font("Arial", 12) + selected + (inheritance === "reset" ? '<w:u w:val="none"/>' : "")) + run("plain", '<w:u w:val="none"/>');
    const actual = await convert(fixture(kind, content, definitions, paragraph), route);
    assert.equal(waves(actual).length, inheritance === "reset" ? 0 : 1);
    assert.ok(actual.glyphs.filter(g => g.unicode === "H").every(g => g.fontSize === 12), "wave bits do not become superscript");
  });
}

for (const [route, kind] of [["command", "footnote"], ["sync", "endnote"]] as const)
it(`restarts waves only at wrapped ${kind} lines (${route})`, async () => {
  const content = (underline: string) => run("HH HH HH HH HH HH HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`);
  const actual = await convert(fixture(kind, content("wave"), "", "", 4320), route);
  const single = await convert(fixture(kind, content("single"), "", "", 4320), route);
  assert.deepEqual(layout(actual), layout(single));
  const paths = waves(actual);
  assert.ok(paths.length > 1);
  assert.equal(new Set(paths.map(p => p.segments[0]?.kind === "move" && p.segments[0].y)).size, paths.length);
});

for (const failure of ["output limit", "cancellation"] as const)
for (const [kind, script] of [
  ["body", "baseline"], ["footnote", "superscript"], ["endnote", "subscript"]
] as const)
it(`keeps ${kind} ${script} wave storage bounded and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, run("HH HH", `<w:u w:val="wave"/><w:vertAlign w:val="${script}"/>`)), previous = Uint8Array.of(1, 2, 3);
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let curves = 0;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.endsWith(" c\n") && ++curves === 1) controller.abort();
    await append.call(this, value);
  });
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  if (failure === "cancellation") assert.equal(curves, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});

// Recorded converter 2.7.2 / LibreOffice WASM 24.8.8.0, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Rectangles use top-down PDF points.
for (const sample of recordedScripts)
for (const route of (sample.name.startsWith("wave-reduced") ? ["command"] : ["command", "sync"]) as Route[])
it(`keeps the recorded automatic script wave continuous: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-script-wave-space/${sample.name}.docx`, import.meta.url)));
  const actual = await convert(input, route);
  assert.equal(waves(actual).length, 1, "ordinary script spaces must not restart the wave");
  const path = waves(actual)[0]!, start = path.segments[0]!, end = path.segments.at(-1)!;
  assert.ok(start.kind === "move" && end.kind === "cubic");
  assert.equal(path.segments.length - 1, sample.curves);
  assert.equal(path.strokeWidth, 0.05);
  assert.ok(Math.abs(start.x - sample.rect[0]!) < 0.2);
  assert.ok(Math.abs(end.x - sample.rect[2]!) < 0.2);
  assert.ok(Math.abs(start.y - (792 - (sample.rect[1]! + sample.rect[3]!) / 2)) < 0.01);
  for (const [index, curve] of path.segments.slice(1).entries()) {
    assert.ok(curve.kind === "cubic");
    assert.ok(Math.abs(curve.x1 - start.x - index * 1.6) < 0.001);
    assert.ok(Math.abs(curve.y1 - start.y) < 0.001);
    assert.ok(Math.abs(curve.y2 - start.y - (index % 2 ? -0.8 : 0.8)) < 0.001);
    assert.ok(Math.abs(curve.x - start.x - (index + 1) * 1.6) < 0.001);
    assert.ok(Math.abs(curve.y - start.y) < 0.001);
  }
  assert.ok(actual.glyphs.filter(g => g.unicode === "H").every(g => g.fontSize === 7));
  if (sample.name.startsWith("wave-compose")) {
    const name = sample.name.slice(0, -4) + "single";
    const single = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-script-wave-space/${name}.docx`, import.meta.url))), route);
    assert.deepEqual(layout(actual), layout(single), "wave painting preserves font, scale, rise and glyph placement");
  }
});

for (const route of ["command", "sync"] as const)
for (const script of ["superscript", "subscript"])
for (const [kind, boundary] of [
  ["body", "spaces"], ["footnote", "style"], ["endnote", "hard space"], ["body", "wrap"]
] as const)
it(`preserves ${script} wave ${boundary} boundaries in ${kind} (${route})`, async () => {
  const content = (underline: string) => {
    const properties = font("Arial", 12) + `<w:vertAlign w:val="${script}"/><w:u w:val="${underline}"/>`;
    return boundary === "style" ? run("HH ", properties) + run("HH", properties + '<w:b/>')
      : run(boundary === "spaces" ? "HH   HH" : boundary === "hard space" ? "HH\u00a0HH HH" : "HH HH HH HH HH HH HH HH", properties);
  };
  const width = boundary === "wrap" ? 4320 : 12240;
  const actual = await convert(fixture(kind, content("wave"), "", "", width), route);
  const single = await convert(fixture(kind, content("single"), "", "", width), route);
  assert.deepEqual(layout(actual), layout(single));
  const paths = waves(actual);
  if (boundary === "wrap") {
    const lines = new Set(actual.glyphs.filter(g => g.unicode === "H").map(g => Math.round(g.baselineY * 1000)));
    assert.ok(lines.size > 1);
    assert.equal(paths.length, lines.size, "one continuous wave per wrapped line");
    assert.equal(new Set(paths.map(p => p.segments[0]?.kind === "move" && p.segments[0].y)).size, paths.length);
  } else assert.equal(paths.length, boundary === "style" ? 2 : boundary === "hard space" ? 3 : 1);
});

// Recorded LibreOffice WASM 24.8.8: Courier 24pt HH HH spans exactly
// ten 7.2pt half-waves; HHHH spans eight. Times 24pt completes fifteen.
for (const route of ["command", "sync"] as const)
for (const [kind, family, text, count, span] of [
  ["body", "Courier New", "HH HH", 10, 72],
  ["footnote", "Courier New", "HHHH", 8, 57.6],
  ["endnote", "Times New Roman", "HH HH", 15, 78]
] as const)
it(`ends integral DOCX ${kind} ${family} ${text} waves at the selected span (${route})`, async () => {
  const content = (underline: string) => run("Before ", font("Arial", 12))
    + run(text, font(family, 24) + `<w:u w:val="${underline}"/>`) + run(" after", font("Arial", 12));
  const actual = await convert(fixture(kind, content("wave")), route);
  const single = await convert(fixture(kind, content("single")), route);
  assert.deepEqual(layout(actual), layout(single));
  assert.equal(waves(actual).length, 1);
  const path = waves(actual)[0]!, start = path.segments[0]!, end = path.segments.at(-1)!;
  assert.equal(path.segments.length - 1, count, `${family} ${text}`);
  assert.ok(start.kind === "move" && end.kind === "cubic");
  assert.ok(Math.abs(end.x - start.x - span) < 0.001);
});

for (const [family, size, halfWave] of [
  ["Courier", 24, 7.2], ["Courier", 12, 3.6],
  ["Times-Roman", 24, 5.2], ["Helvetica", 12, 2.6]
] as const) it(`quantizes ${family} ${size}pt wave spans independently of the origin`, () => {
  // Writer passes integer twips to appendWaveLine. One twip beyond a
  // completed half-wave is a real partial wave; arithmetic noise is not.
  for (const left of [0, 128.688, 131.352, 135.36, -128.688]) {
    for (const [extra, count] of [[-0.05, 10], [-1e-12, 10], [0, 10], [1e-12, 10], [0.05, 11], [halfWave / 2, 11]] as const) {
      const segments = [...docxWaveUnderline(left, left + 10 * halfWave + extra, 100, size, false, false, family)];
      assert.equal(segments.length - 1, count, `origin=${left}, extra=${extra}`);
      assert.ok(Math.abs(segments.at(-1)!.x - left - count * halfWave) < 1e-10);
    }
  }
});
