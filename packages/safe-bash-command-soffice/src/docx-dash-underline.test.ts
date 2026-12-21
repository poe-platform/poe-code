import assert from "node:assert/strict";
import { it } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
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
const dashes = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => !!path.dashArray?.length);
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
const font = (family: string, size: number) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;

// Recorded converter 2.7.2 WASM: ordinary spaces continue a single dash phase;
// NBSP owns its own portion. These endpoints retain our existing outer geometry,
// independently of the recorded reference's separate endnote origin difference.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [family, left, ends, thickness, top] of [
  ["Arial", 113.5, [151.48, 151.492, 172.132], 0.6, 107.65],
  ["Times-New-Roman", 110.45, [150.77, 150.794, 172.418], 0.7, 107.7],
  ["Courier-New", 125.2, [161.2, 161.2, 182.8], 0.8, 107]
] as const)
for (const [index, text] of ["space", "nbsp", "nbsp-space"].entries()) {
  if ((route === "file" || route === "async") && (family !== "Times-New-Roman" || text !== "space")) continue;
  it(`keeps recorded endnote dash ${family} ${text} continuous (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-dash-space/endnote-${family}-dash-${text}.docx`, import.meta.url)));
    const actual = await convert(input, route), paths = dashes(actual);
    assert.equal(paths.length, text === "space" ? 1 : 3);
    const start = paths[0]!.segments[0]!, end = paths.at(-1)!.segments[1]!;
    assert.ok(start.kind === "move" && end.kind === "line");
    assert.ok(Math.abs(start.x - left) < 0.001);
    assert.ok(Math.abs(end.x - ends[index]!) < 0.001);
    for (const path of paths) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.ok(Math.abs(start.y - (792 - top)) < 0.001);
      assert.equal(path.strokeWidth, thickness);
      assert.deepEqual(path.dashArray, [4 * thickness, 2 * thickness]);
      assert.deepEqual(Object.values(path.strokeColor!).map(n => Math.round(n * 255)), [0, 128, 255]);
      assert.equal(path.dashPhase ?? 0, 0);
    }
  });
}

for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Times New Roman", "Courier New"])
for (const size of [9, 18, 24])
it(`keeps endnote ordinary-space dash continuity and glyphs at ${family} ${size}pt (${route})`, async () => {
  const content = (underline: string) => run("Before ", font(family, size))
    + run("HH HH HH", font(family, size) + `<w:u w:val="${underline}" w:color="0080FF"/><w:b/><w:i/>`)
    + run(" after", font(family, size));
  const single = await convert(fixture("endnote", content("single")), route);
  const actual = await convert(fixture("endnote", content("dash")), route);
  assert.deepEqual(layout(actual), layout(single));
  assert.equal(dashes(actual).length, 1);
  const solids = single.paths.filter(p => p.strokeColor?.b === 1 && p.strokeColor.r === 0);
  assert.deepEqual(dashes(actual)[0]!.segments, [solids[0]!.segments[0], solids.at(-1)!.segments[1]]);
});

for (const route of ["command", "sync"] as const)
for (const boundary of ["color", "style", "plain", "break"] as const)
it(`preserves explicit endnote dash ${boundary} boundaries (${route})`, async () => {
  const properties = font("Times New Roman", 12) + '<w:u w:val="dash" w:color="0080FF"/>';
  const content = boundary === "break"
    ? `<w:r><w:rPr>${properties}</w:rPr><w:t>HH HH</w:t><w:br/><w:t>HH HH</w:t></w:r>`
    : run("HH HH", properties) + (boundary === "plain" ? run(" plain ", font("Times New Roman", 12)) : "")
      + run("HH HH", boundary === "color" ? font("Times New Roman", 12) + '<w:u w:val="dash" w:color="FF0000"/>'
        : properties + (boundary === "style" ? '<w:b/>' : ""));
  const paths = dashes(await convert(fixture("endnote", content), route));
  assert.equal(paths.length, 2);
  if (boundary === "color") assert.notDeepEqual(paths[0]!.strokeColor, paths[1]!.strokeColor);
  if (boundary === "break") {
    const first = paths[0]!.segments[0]!, second = paths[1]!.segments[0]!;
    assert.ok(first.kind === "move" && second.kind === "move");
    assert.notEqual(first.y, second.y);
  }
});

it("keeps endnote dash source portions across single-byte retained chunks", async t => {
  const content = (underline: string) => run("Before ", font("Times New Roman", 12))
    + run("HH\u00a0HH HH", font("Times New Roman", 12) + `<w:u w:val="${underline}"/><w:b/><w:i/>`)
    + run(" after", font("Times New Roman", 12));
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  let chunks = 0;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function* (this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.apply(this, args)) {
      for (let offset = 0; offset < bytes.length; offset++) { chunks++; yield bytes.subarray(offset, offset + 1); }
    }
  });
  const expected = await convert(fixture("endnote", content("single")), "command");
  const actual = await convert(fixture("endnote", content("dash")), "command");
  assert.ok(chunks > 20);
  assert.equal(dashes(actual).length, 3);
  assert.deepEqual(layout(actual), layout(expected));
});

// LibreOffice WASM 24.8.8 / converter 2.7.2: long dashes use [8h, 2h]
// with the same single-underline font metrics, glyph layout and note separators.
const underlines = [
  {underline: "dash", pattern: [4, 2], prefix: "underline-pattern-next"},
  {underline: "dotDotDash", pattern: [4, 2, 1, 2, 1, 2], prefix: "underline-pattern-next"},
  {underline: "dashLong", pattern: [8, 2], prefix: "underline-more-next"},
  {underline: "dashLongHeavy", pattern: [8, 2], prefix: "underline-heavy-next"},
  {underline: "dashDotDotHeavy", pattern: [4, 2, 1, 2, 1, 2], prefix: "underline-heavy-next"},
  {underline: "dashedHeavy", pattern: [4, 2], prefix: "underline-heavy-next"},
  {underline: "dashDotHeavy", pattern: [4, 2, 1, 2], prefix: "underline-heavy-next"}
];

for (const route of ["command", "sync"] as const)
for (const [kind, family, size] of [
  ["body", "Arial", 12], ["body", "Times New Roman", 24],
  ["footnote", "Arial", 24], ["footnote", "Courier New", 12], ["footnote", "DejaVu Sans", 24],
  ["endnote", "Times New Roman", 12], ["endnote", "Courier New", 24], ["endnote", "DejaVu Sans", 12]
] as const)
it(`paints all dash patterns in ${family} ${size}pt ${kind} (${route})`, async t => {
  const content = (value: string) => run("Before ", font(family, size)) + run("HH\u00a0HH HH", font(family, size) + `<w:u w:val="${value}" w:color="0080FF"/><w:b/><w:i/>`) + run(" after", font(family, size));
  const single = await convert(fixture(kind, content("single")), route);
  for (const {underline, pattern} of underlines)
  await t.test(`paints ${family} ${size}pt ${kind} ${underline} portions (${route})`, async () => {
    const actual = await convert(fixture(kind, content(underline)), route);
    assert.deepEqual(layout(actual), layout(single));
    assert.equal(dashes(actual).length, 3);
    const solids = single.paths.filter(p => p.strokeColor?.b === 1 && p.strokeColor.r === 0);
    const solid = solids[0]!;
    assert.deepEqual(Object.values(solid.strokeColor!).map(n => Math.round(n * 255)), [0, 128, 255]);
    const portions = dashes(actual);
    const first = portions[0]!.segments[0]!, last = portions.at(-1)!.segments[1]!;
    assert.ok(first.kind === "move" && last.kind === "line");
    assert.ok(solid.segments[0]!.kind === "move" && solid.segments[1]!.kind === "line");
    const solidEnd = solids.at(-1)!.segments[1]!;
    assert.ok(solidEnd.kind === "line");
    // Uniform isolated body selections share the local glyph paint origin.
    // Patterns retain their glyph span; single underlines use the device width.
    const firstGlyph = actual.glyphs[7]!, lastGlyph = actual.glyphs[14]!;
    const left = kind === "body" ? firstGlyph.matrix[4] : solid.segments[0]!.x;
    const right = kind === "body" ? lastGlyph.matrix[4] + lastGlyph.advanceWidth : solidEnd.x;
    assert.ok(Math.abs(first.x - left) < 0.002, `pattern origin ${first.x}, expected ${left}`);
    assert.ok(Math.abs(last.x - right) < 0.002, `pattern endpoint ${last.x}, expected ${right}`);
    for (const path of portions) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      // Bold-italic face metrics at the 720dpi reference device, before rounding.
      const heavy = family === "Arial" ? (size === 12 ? [1.3, 0] : [2.6, 0])
        : family === "Times New Roman" ? (size === 12 ? [1.3, 0] : [2.6, 0])
        : family === "Courier New" ? (size === 12 ? [1.7, 0] : [3.3, 0])
        : size === 12 ? [1.1, -0.1] : [2.2, 0.1];
      const width = underline.endsWith("Heavy") ? heavy[0]! : solid.strokeWidth!;
      assert.ok(Math.abs(start.y - solid.segments[0]!.y + (underline.endsWith("Heavy") ? heavy[1]! : 0)) < 0.001);
      assert.deepEqual(path.dashArray, pattern.map(n => n * width));
      assert.equal(path.strokeWidth, width);
      assert.deepEqual(path.strokeColor, solid.strokeColor);
      assert.equal(path.dashPhase ?? 0, 0);
      assert.equal(path.lineCap ?? 0, 0);
    }
  });
});

for (const [kind, script] of [
  ["body", "baseline"], ["body", "superscript"], ["body", "subscript"],
  ["footnote", "superscript"], ["endnote", "subscript"]
] as const)
it(`keeps dash patterns, ${script}, scale and outline independent in ${kind}`, async t => {
  const controls = await Promise.all([50, 600].map(async scale => {
    const content = (underline: string) => run("HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/><w:vertAlign w:val="${script}"/><w:w w:val="${scale}"/>`);
    return {
      content,
      single: await convert(fixture(kind, content("single")), "command"),
      syncSingle: await convert(fixture(kind, content("single")), "sync")
    };
  }));
  for (const {underline} of underlines)
  await t.test(`keeps ${underline}, ${script}, scale and outline independent in ${kind}`, async () => {
    for (const {content, single, syncSingle} of controls) {
      const actual = await convert(fixture(kind, content(underline)), "command");
      const sync = await convert(fixture(kind, content(underline)), "sync");
      assert.deepEqual(layout(actual), layout(single));
      assert.deepEqual(layout(sync), layout(syncSingle));
      assert.equal(dashes(actual).length, 1);
      assert.ok(actual.glyphs.some(g => g.unicode === "H"), "scale must not turn glyphs into outlines");
      assert.deepEqual(dashes(actual).map(p => p.strokeWidth), dashes(sync).map(p => p.strokeWidth));
    }
  });
});

for (const prefix of new Set(underlines.map(value => value.prefix)))
for (const route of ["command", "sync", "file", "async"] as const)
for (const kind of (["body", "footnote", "endnote"] as const).filter(kind => route === "command" || route === "sync" || kind === (route === "file" ? "body" : "footnote"))) {
  const variants = underlines.filter(value => value.prefix === prefix && (route === "command" || route === "sync"
    || value.underline === (route === "file" ? "dashDotHeavy" : "dashLongHeavy")));
  if (!variants.length) continue;
  it(`renders recorded ${prefix} ${kind} underlines (${route})`, async t => {
    const single = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-dash-underline/${prefix}-${kind}-single.docx`, import.meta.url))), route);
    for (const {underline, pattern} of variants)
    await t.test(`renders recorded ${kind} ${underline} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/${underline === "dashDotHeavy" ? "docx-dashdotheavy-underline" : underline === "dashLongHeavy" ? "docx-dashlongheavy-underline" : "docx-dash-underline"}/${prefix}-${kind}-${underline}.docx`, import.meta.url)));
      const actual = await convert(input, route);
      assert.deepEqual(layout(actual), layout(single));
      assert.equal(dashes(actual).length, 1);
      const path = dashes(actual)[0]!;
      assert.deepEqual(path.dashArray, pattern.map(n => n * (underline.endsWith("Heavy") ? 1.3 : 0.6)));
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.equal(path.dashPhase ?? 0, 0);
      assert.equal(path.lineCap ?? 0, 0);
      assert.equal(path.strokeWidth, underline.endsWith("Heavy") ? 1.3 : 0.6);
      const start = path.segments[0]!, end = path.segments[1]!;
      assert.ok(start.kind === "move" && end.kind === "line");
      const expected = kind === "body" ? [128.8, 163.4, 84.55] : kind === "footnote" ? [135.45, 173.45, 718.75] : [131.45, 169.45, 138];
      assert.ok(Math.abs(start.x - expected[0]!) < 0.2);
      assert.ok(Math.abs(end.x - expected[1]!) < 0.2);
      assert.ok(Math.abs(start.y - (792 - expected[2]!)) < 0.2);
      assert.deepEqual(actual.paths.filter(p => !p.dashArray?.length), single.paths.filter(p => Math.abs((p.strokeWidth ?? 0) - 0.6) >= 0.001), "note separator remains solid");
    });
  });
}

for (const route of ["command", "sync"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
it(`restarts dash patterns only at wrapped ${kind} lines (${route})`, async t => {
  const content = (underline: string) => run("HH HH HH HH HH HH HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`);
  const single = await convert(fixture(kind, content("single"), "", "", 4320), route);
  for (const {underline} of underlines)
  await t.test(`restarts ${underline} only at wrapped ${kind} lines (${route})`, async () => {
    const actual = await convert(fixture(kind, content(underline), "", "", 4320), route);
    assert.deepEqual(layout(actual), layout(single));
    const paths = dashes(actual);
    assert.ok(paths.length > 1);
    assert.equal(new Set(paths.map(p => p.segments[0]?.kind === "move" && p.segments[0].y)).size, paths.length);
  });
});

for (const {underline} of underlines) {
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
    assert.equal(dashes(actual).length, inheritance === "reset" ? 0 : 1);
    assert.ok(actual.glyphs.filter(g => g.unicode === "H").every(g => g.fontSize === 12), "dash bits do not become superscript");
  });
}

for (const kind of ["body", "footnote", "endnote"] as const)
for (const failure of ["output limit", "cancellation"] as const)
for (const script of ["baseline", "superscript", "subscript"])
it(`keeps ${kind} ${script} ${underline} storage bounded and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, run("HH HH", `<w:u w:val="${underline}"/><w:vertAlign w:val="${script}"/>`)), previous = Uint8Array.of(1, 2, 3);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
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
    return write.call(this, position, bytes);
  });
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let curves = 0;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes(" d\n") && ++curves === 1) controller.abort();
    await append.call(this, value);
  });
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  if (failure === "cancellation") assert.equal(curves, 1);
  assert.ok(used.size > 0);
  for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
});


}

it("continues rejecting unsupported DOCX underline kinds", () => {
  for (const value of ["invalid", "longDash", "dashHeavy"])
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], new Map([["/input.docx", fixture("body", run("HH", `<w:u w:val="${value}"/>`))]])).exitCode, 1);
});

for (const underline of ["dashLong", "dashedHeavy", "dashDotDotHeavy", "dashDotHeavy"]) {
for (const route of ["command", "file", "async"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const) {
  if (route === "async" && (failure === "input limit" || failure === "output limit")) continue;
  it(`keeps ${underline} source, storage and output atomic (${route}, ${failure})`, async t => {
    const input = fixture("body", run("HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`));
    const original = input.slice(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
    const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
    const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
    let painted = false;
    t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
      used.add(this); assert.ok(size <= 16384);
      return read.call(this, position, size);
    });
    t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
      used.add(this); assert.ok(bytes.length <= 16384);
      if (new TextDecoder().decode(bytes).includes(underline === "dashDotHeavy" ? "[5.2 2.6 1.3 2.6] 0 d" : underline === "dashDotDotHeavy" ? "[5.2 2.6 1.3 2.6 1.3 2.6] 0 d" : underline.endsWith("Heavy") ? "[5.2 2.6] 0 d" : "[4.8 1.2] 0 d")) {
        await this.prepare();
        painted = true;
        if (failure === "cancellation") controller.abort();
        if (failure === "storage") throw new Error("underline storage failure");
      }
      return write.call(this, position, bytes);
    });
    t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {
      await close.call(this); closed.add(this);
    });
    const scratch = new Set<unknown>();
    let opened = 0;
    const filesystem = {...fs,
      async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
        const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
      },
      async release(...args: Parameters<typeof fs.release>) { scratch.delete(args[1]); return fs.release(...args); }
    };
    try {
      await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
      const args = ["--convert-to", "pdf", "/input.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
      const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
      const operation = async () => route === "async" ? runSofficeCli(args, files, "/", {signal: controller.signal})
        : route === "file" ? runSofficeFileCli(args, {filesystem, signal: controller.signal, limits, ...io})
        : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
          ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
      if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
      else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
      else assert.equal((await operation()).exitCode, failure === "none" ? 0 : 1);
      if (failure !== "input limit") {
        assert.ok(painted, "dash painting was reached");
        if (route !== "async") assert.ok(opened > 0, "caller-owned backing was used");
      }
      assert.equal(scratch.size, 0);
      for (const storage of used) assert.ok(closed.has(storage), "temporary storage closes");
      assert.deepEqual(input, original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      if (failure !== "none") {
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
        assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
      }
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    } finally { await fs.destroy(); }
  });
}

it(`preserves ${underline} source and existing output when sync PDF storage fails`, t => {
  const input = fixture("body", run("HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`));
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  let painted = false;
  t.mock.method(PdfDocument.prototype, "save", function(this: PdfDocument) {
    painted = this.getPage(0).evaluateDisplayList().paths.some(path => path.dashArray?.[0] === (underline.endsWith("Heavy") ? 5.2 : 4.8));
    throw new Error("PDF storage failure");
  });
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 1);
  assert.ok(painted);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});

}

for (const route of ["command", "sync"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
it(`keeps adjacent ordinary and heavy dash identities in ${kind} (${route})`, async () => {
  const content = run("HH", font("Arial", 12) + '<w:u w:val="dash" w:color="FF0000"/>')
    + run("HH", font("Arial", 12) + '<w:u w:val="dashedHeavy" w:color="0080FF"/>')
    + run("plain", font("Arial", 12) + '<w:u w:val="none"/>');
  const paths = dashes(await convert(fixture(kind, content), route));
  assert.deepEqual(paths.map(path => path.dashArray), [[2.4, 1.2], [5.2, 2.6]]);
  assert.deepEqual(paths.map(path => path.strokeWidth), [0.6, 1.3]);
  assert.deepEqual(paths.map(path => Object.values(path.strokeColor!).map(value => Math.round(value * 255))), [[255, 0, 0], [0, 128, 255]]);
});

for (const route of ["command", "sync"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
it(`keeps adjacent dash-dot-dot and heavy dash identities in ${kind} (${route})`, async () => {
  const content = run("HH", font("Arial", 12) + '<w:u w:val="dotDotDash" w:color="FF0000"/>')
    + run("HH", font("Arial", 12) + '<w:u w:val="dashDotDotHeavy" w:color="0080FF"/>')
    + run("HH", font("Arial", 12) + '<w:u w:val="dashedHeavy"/>')
    + run("plain", font("Arial", 12) + '<w:u w:val="none"/>');
  const paths = dashes(await convert(fixture(kind, content), route));
  assert.deepEqual(paths.map(path => path.dashArray), [[2.4, 1.2, 0.6, 1.2, 0.6, 1.2], [5.2, 2.6, 1.3, 2.6, 1.3, 2.6], [5.2, 2.6]]);
  assert.deepEqual(paths.map(path => path.strokeWidth), [0.6, 1.3, 1.3]);
  assert.deepEqual(paths.map(path => Object.values(path.strokeColor!).map(value => Math.round(value * 255))), [[255, 0, 0], [0, 128, 255], [0, 0, 0]]);
});

for (const route of ["command", "sync", "file", "async"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
it(`keeps dash-dot and heavy dash identities in ${kind} (${route})`, async () => {
  const content = ["dotDash", "dashDotHeavy", "dashedHeavy", "dotDotDash", "dashLong", "none"]
    .map(underline => run("HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`)).join("");
  const paths = dashes(await convert(fixture(kind, content), route));
  assert.deepEqual(paths.map(path => path.dashArray), [[2.4, 1.2, 0.6, 1.2], [5.2, 2.6, 1.3, 2.6], [5.2, 2.6], [2.4, 1.2, 0.6, 1.2, 0.6, 1.2], [4.8, 1.2]]);
  assert.deepEqual(paths.map(path => path.strokeWidth), [0.6, 1.3, 1.3, 0.6, 0.6]);
});
