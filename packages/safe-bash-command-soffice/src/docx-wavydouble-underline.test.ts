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
const waves = (display: Awaited<ReturnType<typeof convert>>) => display.paths.filter(path => path.segments[1]?.kind === "cubic");
const layout = (display: Awaited<ReturnType<typeof convert>>) => display.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(n => Math.round(n * 1e6) / 1e6)}));
const font = (family: string, size: number) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="${size * 2}"/>`;

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2. Double waves use
// reduced height and spacing derived from the original font wave metrics.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [kind, left, top, count] of [["body", 128.8, 84.75, 22], ["footnote", 135.45, 718.95, 24], ["endnote", 131.45, 138.2, 24]] as const)
it(`renders supplied double DOCX ${kind} waves (${route})`, async () => {
  const input = async (style: string) => new Uint8Array(await readFile(new URL(`./fixtures/${style === "wave" ? "docx-wavyheavy-underline" : "docx-wavydouble-underline"}/underline-heavy-next-${kind}-${style}.docx`, import.meta.url)));
  const actual = await convert(await input("wavyDouble"), route), ordinary = await convert(await input("wave"), route);
  assert.deepEqual(layout(actual), layout(ordinary));
  assert.deepEqual(actual.paths.filter(p => p.segments[1]?.kind !== "cubic"), ordinary.paths.filter(p => p.segments[1]?.kind !== "cubic"), "note separators remain unchanged");
  assert.equal(waves(actual).length, 2);
  for (const [line, path] of waves(actual).entries()) {
    const start = path.segments[0]!;
    assert.ok(start.kind === "move");
    assert.equal(path.strokeWidth, 0.05);
    assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    assert.deepEqual(path.dashArray ?? [], []);
    assert.equal(path.dashPhase ?? 0, 0);
    assert.equal(path.lineCap ?? 0, 0);
    assert.ok(Math.abs(start.x - left) < 0.2, "reference-device horizontal placement");
    assert.ok(Math.abs(start.y - (792 - top - line * 0.55)) < 0.001);
    assert.equal(path.segments.length, count + 1);
    for (const [index, curve] of path.segments.slice(1).entries()) {
      assert.ok(curve.kind === "cubic");
      assert.ok(Math.abs(curve.x1 - start.x - index * 1.6) < 0.001);
      assert.ok(Math.abs(curve.y1 - start.y) < 0.001);
      assert.ok(Math.abs(curve.x2 - start.x - (index * 2 + 1) * 0.8) < 0.001);
      assert.ok(Math.abs(curve.y2 - start.y - (index % 2 ? -0.8 : 0.8)) < 0.001);
      assert.ok(Math.abs(curve.x - start.x - (index + 1) * 1.6) < 0.001);
      assert.ok(Math.abs(curve.y - start.y) < 0.001);
    }
  }
});

// Bold-italic face metrics: Liberation descents are 25/51, 26/52,
// and 36/72 device pixels; DejaVu uses its OpenType underline metrics.
for (const route of ["command", "sync"] as const)
for (const [kind, family, size, delta, offset, gap] of [
  ["body", "Arial", 12, 0.8, 1.5, 0.55],
  ["footnote", "Arial", 24, 1.7, 3.0, 0.95],
  ["endnote", "Times New Roman", 12, 0.8, 1.6, 0.55],
  ["body", "Times New Roman", 24, 1.7, 3.1, 0.95],
  ["footnote", "Courier New", 12, 1.2, 2.15, 0.65],
  ["endnote", "Courier New", 24, 2.4, 4.25, 1.25],
  ["body", "DejaVu Sans", 12, 0.7, 0.95, 0.45],
  ["footnote", "DejaVu Sans", 24, 1.4, 1.95, 0.85]
] as const)
it(`paints ${family} ${size}pt double-wave portions in ${kind} (${route})`, async () => {
  const content = (underline: string) => run("Before ", font(family, size))
    + run("HH\u00a0HH HH", font(family, size) + `<w:u w:val="${underline}" w:color="0080FF"/><w:b/><w:i/>`)
    + run(" after", font(family, size));
  const actual = await convert(fixture(kind, content("wavyDouble")), route);
  assert.deepEqual(layout(actual), layout(await convert(fixture(kind, content("wave")), route)));
  assert.equal(waves(actual).length, 6, "NBSP separates portions; ordinary spaces stay continuous");
  for (const [index, path] of waves(actual).entries()) {
    const start = path.segments[0]!, curve = path.segments[1]!;
    assert.ok(start.kind === "move" && curve.kind === "cubic");
    const first = actual.glyphs.find(g => g.unicode === "H")!;
    assert.ok(Math.abs(first.baselineY - start.y - offset - index % 2 * gap) < 0.001, `offset=${first.baselineY - start.y}, delta=${curve.y2 - start.y}`);
    assert.ok(Math.abs(curve.y2 - start.y - delta) < 0.001);
    assert.equal(path.strokeWidth, 0.05);
    assert.deepEqual(Object.values(path.strokeColor!).map(n => Math.round(n * 255)), [0, 128, 255]);
  }
});

const pattern = "wavyDouble";
for (const route of ["command", "sync"] as const) {
  for (const [kind, inheritance] of [
    ["body", "character"], ["footnote", "paragraph"],
    ["endnote", "defaults"], ["body", "reset"]
  ] as const)
  it(`resolves ${inheritance} ${pattern} inheritance in ${kind} (${route})`, async () => {
    const properties = `<w:u w:val="${pattern}" w:color="FFFFFF"/>`;
    const definitions = inheritance === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${properties}</w:rPr></w:rPrDefault></w:docDefaults>`
      : `<w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${properties}</w:rPr></w:style><w:style w:type="${inheritance === "paragraph" ? "paragraph" : "character"}" w:styleId="Target"><w:name w:val="Target"/><w:basedOn w:val="Base"/></w:style>`;
    const paragraph = inheritance === "paragraph" ? '<w:pStyle w:val="Target"/>' : "";
    const selected = inheritance === "character" || inheritance === "reset" ? '<w:rStyle w:val="Target"/>' : "";
    const content = run("HH HH", font("Arial", 12) + selected + (inheritance === "reset" ? '<w:u w:val="none"/>' : "")) + run("plain", '<w:u w:val="none"/>');
    const actual = await convert(fixture(kind, content, definitions, paragraph), route);
    assert.equal(waves(actual).length, inheritance === "reset" ? 0 : 2);
    assert.ok(waves(actual).every(path => path.strokeColor?.r === 1 && path.strokeColor.g === 1 && path.strokeColor.b === 1), JSON.stringify(waves(actual).map(path => path.strokeColor)));
    assert.ok(actual.glyphs.filter(g => g.unicode === "H").every(g => g.fontSize === 12), "wavyDouble bits do not become superscript");
  });
}

for (const [route, kind] of [["command", "footnote"], ["sync", "endnote"]] as const)
it(`restarts ${pattern} only at wrapped ${kind} lines (${route})`, async () => {
  const content = (underline: string) => run("HH HH HH HH HH HH HH HH", font("Arial", 12) + `<w:u w:val="${underline}"/>`);
  const actual = await convert(fixture(kind, content(pattern), "", "", 4320), route);
  const single = await convert(fixture(kind, content("single"), "", "", 4320), route);
  assert.deepEqual(layout(actual), layout(single));
  const paths = waves(actual);
  assert.ok(paths.length > 1);
  assert.equal(new Set(paths.map(p => p.segments[0]?.kind === "move" && p.segments[0].y)).size, paths.length);
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
for (const [kind, script] of [
  ["body", "baseline"], ["footnote", "superscript"], ["endnote", "subscript"]
] as const)
it(`keeps ${kind} ${script} ${pattern} storage bounded and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), input = fixture(kind, run("HH HH", `<w:u w:val="${pattern}"/><w:vertAlign w:val="${script}"/>`)), previous = Uint8Array.of(1, 2, 3);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close;
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) { await close.call(this); closed.add(this); });
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    used.add(this); assert.ok(size <= 16384);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    used.add(this); assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const controller = new AbortController(), append = RetainedPdf.prototype.append;
  let curves = 0;
  if (failure === "cancellation") t.mock.method(RetainedPdf.prototype, "append", async function (this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.endsWith(" c\n") && ++curves === 1) controller.abort();
    await append.call(this, value);
  });
  const command = createSofficeCommand(failure === "input limit" ? {limits: {maxInputBytes: input.length - 1}} : failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  }), failure === "input limit" ? {message: "Input byte limit exceeded"} : failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
  if (failure === "cancellation") assert.equal(curves, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  for (const storage of used) assert.ok(closed.has(storage), "temporary backing closes on failure");
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});

for (const route of ["command", "sync"] as const)
for (const [kind, script, scale] of [["body", "baseline", 50], ["footnote", "superscript", 400], ["endnote", "subscript", 100]] as const)
it(`retains distinct waves, color, scale and ${script} in ${kind} (${route})`, async () => {
  const content = (double: string) => ["wave", double, "wavyHeavy", "single", "none"].map((underline, index) =>
    run("HH", font("Arial", 12) + `<w:u w:val="${underline}" w:color="${index === 1 ? "FF8000" : "000000"}"/><w:vertAlign w:val="${script}"/><w:w w:val="${scale}"/>`)).join("");
  const actual = await convert(fixture(kind, content("wavyDouble")), route);
  assert.deepEqual(layout(actual), layout(await convert(fixture(kind, content("wave")), route)));
  assert.deepEqual(waves(actual).map(path => path.strokeWidth), [0.05, 0.05, 0.05, 0.15]);
  for (const path of waves(actual).slice(1, 3)) assert.deepEqual(Object.values(path.strokeColor!).map(n => Math.round(n * 255)), [255, 128, 0]);
  assert.ok(actual.glyphs.some(g => g.unicode === "H"), "style bits do not become outline flags");
});

const underline = "wavyDouble";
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
      if (new TextDecoder().decode(bytes).endsWith(" c\n")) {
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
        assert.ok(painted, "wave painting was reached");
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
    painted = this.getPage(0).evaluateDisplayList().paths.some(path => path.segments[1]?.kind === "cubic");
    throw new Error("PDF storage failure");
  });
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 1);
  assert.ok(painted);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: Arial 11pt A 10.
// has a 25.6pt device width, sixteen double-wave curves, or eleven ordinary
// curves. The fractional layout width must not add a seventeenth curve.
for (const route of ["command", "sync", "file", "async"] as const)
for (const kind of ["body", "footnote", "endnote"] as const)
for (const [text, doubleCount, waveCount] of [["A 9.", 13, 9], ["A 10.", 16, 11]] as const)
it(`uses the device width for ${kind} ${text} decorations (${route})`, async () => {
  const content = (underline: string) => run("Before ", font("Arial", 12))
    + run(text, font("Arial", 11) + `<w:u w:val="${underline}"/>`) + run(" after", font("Arial", 12));
  const single = await convert(fixture(kind, content("single")), route);
  for (const [underline, count, delta, offset, gap] of [["wave", waveCount, 1.2, 1.2, 0], ["wavyDouble", doubleCount, 0.8, 1.35, 0.45]] as const) {
    const actual = await convert(fixture(kind, content(underline)), route);
    assert.deepEqual(layout(actual), layout(single), "decoration leaves glyph positions unchanged");
    assert.equal(waves(actual).length, underline === "wave" ? 1 : 2);
    const first = actual.glyphs.find(g => g.unicode === "A")!;
    for (const [line, path] of waves(actual).entries()) {
      const start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.equal(path.segments.length - 1, count);
      assert.equal(path.strokeWidth, 0.05);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.ok(Math.abs(start.x - (first.matrix[4] - (kind === "body" ? 0 : 0.1))) < 0.001);
      assert.ok(Math.abs(start.y - first.baselineY + offset + line * gap) < 0.001);
      for (const [index, curve] of path.segments.slice(1).entries()) {
        assert.ok(curve.kind === "cubic");
        assert.ok(Math.abs(curve.x1 - start.x - index * 2 * delta) < 0.001);
        assert.ok(Math.abs(curve.y1 - start.y) < 0.001);
        assert.ok(Math.abs(curve.x2 - start.x - (index * 2 + 1) * delta) < 0.001);
        assert.ok(Math.abs(curve.y2 - start.y - (index % 2 ? -delta : delta)) < 0.001);
        assert.ok(Math.abs(curve.x - start.x - (index + 1) * 2 * delta) < 0.001);
        assert.ok(Math.abs(curve.y - start.y) < 0.001);
      }
    }
  }
});
