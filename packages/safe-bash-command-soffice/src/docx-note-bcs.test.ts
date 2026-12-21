import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import recorded from "./fixtures/docx-note-active-bcs/wasm.json" with {type: "json"};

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
// Supplied paired controls: actual LibreOffice WASM 24.8.8 (converter 2.7.2)
// renders identical glyphs with and without dormant bCs.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`preserves the supplied Latin ${kind} display list (${route})`, async () => {
  const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-note-bcs/${name}.docx`, import.meta.url)));
  const actual = await convert(await fixture(`note-ctl-gate-${kind}-bCs`), route);
  const control = await convert(await fixture(`script-context-reduced-${kind}-latin`), route);
  assert.equal(actual.pageCount, control.pageCount);
  for (let page = 0; page < actual.pageCount; page++)
    assert.deepEqual(actual.getPage(page).evaluateDisplayList(), control.getPage(page).evaluateDisplayList());
});
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", properties: string, inherited = "", scope = "character", text = "café Abc € ™ xyz") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${scope === "paragraph" ? '<w:pStyle w:val="Derived"/>' : ""}</w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:rPr>${scope === "character" ? '<w:rStyle w:val="Derived"/>' : ""}${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="${scope}" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:rFonts w:ascii="Courier New"/><w:b/><w:sz w:val="28"/>${inherited}</w:rPr></w:style><w:style w:type="${scope}" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
// LibreOffice WASM's paired Latin controls also keep currency and trademark
// symbols unchanged. Exercise both standard and embedded Western font paths.
for (const route of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`preserves Latin ${kind} symbols with dormant bCs (${route})`, async () => {
  for (const family of ["Courier New", "Arial"]) {
    const properties = `<w:rFonts w:ascii="${family}"/>`;
    const actual = await convert(note(kind, `${properties}<w:bCs/>`), route);
    const control = await convert(note(kind, properties), route);
    const display = actual.getPage(0).evaluateDisplayList();
    assert.deepEqual(display, control.getPage(0).evaluateDisplayList());
    assert.ok(display.glyphs.map(g => g.unicode).join("").includes("café Abc € ™ xyz"));
  }
});
for (const kind of ["footnote", "endnote"] as const)
for (const value of [undefined, "0", "1", "false", "true", "off", "on"])
it(`${kind} bCs ${value ?? "implicit"} preserves the complete plain display list`, async () => {
  const properties = `<w:bCs${value === undefined ? "" : ` w:val="${value}"`}/>`;
  const actual = await convert(note(kind, properties), "command");
  const control = await convert(note(kind, ""), "command");
  assert.deepEqual(actual.getPage(0).evaluateDisplayList(), control.getPage(0).evaluateDisplayList());
});
for (const kind of ["footnote", "endnote"] as const)
for (const scope of ["character", "paragraph"])
for (const value of ["true", "false"])
it(`${kind} preserves inherited bCs ${value} and direct reset in ${scope} styles`, async () => {
  const control = await convert(note(kind, "", "", scope), "sync");
  for (const direct of ["", '<w:bCs w:val="false"/>']) {
    const actual = await convert(note(kind, direct, `<w:bCs w:val="${value}"/>`, scope), "sync");
    assert.deepEqual(actual.getPage(0).evaluateDisplayList(), control.getPage(0).evaluateDisplayList());
  }
});
for (const kind of ["footnote", "endnote"] as const)
it(`${kind} still rejects unsupported structures alongside bCs`, () => {
  const input = note(kind, '<w:bCs/><w:unsupported/>'), previous = encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} content: unsupported`), result.stderr);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`${kind} bCs preserves input and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = note(kind, "<w:bCs/>", "", "character", "سلام שלום"), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /byte limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage limit", "cancel publication"] as const)
it(`${kind} bCs preserves bounded storage and atomic output: ${failure}`, async () => {
  // Force backing-store IO beyond both published and current retained caches.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(note(kind, "<w:bCs/>", "", "character", "café سلام שלום"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
  fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
  fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded caller backing reads"); return read(...args); };
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded caller backing writes");
      if (++writes === 8 && failure === "storage limit") throw stopped;
    }
    return write(...args);
  };
  fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
    for await (const bytes of chunks) {
      largest = Math.max(largest, bytes.length);
      if (failure === "cancel publication") controller.abort(stopped);
      yield bytes;
    }
  })(), options);
  const operation = () => runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
    stdout: {async write() {}}, stderr: {async write() {}}});
  if (failure === "none") {
    assert.equal((await operation()).exitCode, 0);
    assert.ok(largest > 0 && largest <= 16384);
    fs.read = read;
    assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("café"));
  } else await assert.rejects(operation, (error: unknown) => error === stopped);
  fs.read = read;
  assert.ok(created > 0); assert.equal(closed, created);
  if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});

for (const kind of ["footnote", "endnote"] as const)
for (const text of ["हिन्दी"])
for (const scope of ["direct", "character", "paragraph"])
for (const route of ["sync", "async"] as const)
it(`rejects active ${kind} complex bold (${scope}, ${text}, ${route}) atomically`, async () => {
  const input = note(kind, scope === "direct" ? "<w:bCs/>" : "", scope === "direct" ? "" : "<w:bCs/>", scope, text);
  const previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} content: bCs`), result.stderr);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});
for (const property of ["cs", "rtl"])
it(`keeps unsupported ${property} note semantics rejected`, () => {
  const files = new Map([["/input.docx", note("footnote", `<w:bCs/><w:${property} w:val="1"/>`)]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 1);
});
for (const kind of ["footnote", "endnote"] as const)
it(`keeps ${kind} Western bold independent of complex bold resets`, async () => {
  for (const western of ["0", "1"]) {
    const control = await convert(note(kind, `<w:b w:val="${western}"/>`), "sync");
    for (const complex of ["0", "1"]) {
      const actual = await convert(note(kind, `<w:b w:val="${western}"/><w:bCs w:val="${complex}"/>`), "sync");
      const display = actual.getPage(0).evaluateDisplayList();
      assert.deepEqual(display, control.getPage(0).evaluateDisplayList());
      const text = display.glyphs.map(g => g.unicode).join("");
      assert.equal(display.glyphs[text.indexOf("café")]!.fontName.includes("Bold"), western === "1");
    }
  }
});

// Supplied LibreOffice WASM 24.8.8.0.0 PDFs, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Coordinates and outlines
// are recorded independently of our font selection and shaping implementation.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of recorded)
if (route === "command" || route === "sync" || (sample.kind === "footnote" && sample.script === "hebrew"))
it(`renders ${sample.kind} ${sample.script} bCs ${sample.mode} (${route})`, async () => {
  const name = `note-active-ctl-next-${sample.kind}-${sample.script}-bCs-${sample.mode}`;
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-active-bcs/${name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  // Compare the notes; the fixture body has a separate reference-layout gap.
  const noteTop = sample.glyphs.find(g => g.font.includes("DejaVu"))!.y + 0.25;
  const actual = display.glyphs.filter(g => g.unicode.trim() && g.baselineY <= noteTop).sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
  const expected = sample.glyphs.filter(g => g.y <= noteTop).sort((a, b) => b.y - a.y || a.x - b.x);
  assert.equal(actual.length, expected.length);
  for (const [i, g] of actual.entries()) {
    const e = expected[i]!;
    if (sample.script !== "arabic" || !e.font.includes("DejaVu")) assert.equal(g.unicode, e.text);
    assert.equal(g.fontName.split("+").at(-1), e.font);
    assert.equal(g.fontSize, e.size);
    assert.ok(Math.abs(g.matrix[4] - e.x) < 0.4, `${g.unicode} x: ${g.matrix[4]} expected ${e.x}`);
    assert.ok(Math.abs(g.baselineY - e.y) < 0.25, `${g.unicode} baseline: ${g.baselineY} expected ${e.y}`);
    assert.ok(Math.abs(g.advanceWidth - e.advance) < 0.025, `${g.unicode} advance`);
    if (!e.outline) continue;
    assert.equal(g.outline?.segments.length, e.outline.length);
    // Font subsetting can rotate the starting point of an Arabic contour.
    // Compare its real curve bounds and segment count independently of that order.
    for (const axis of ["x", "y"]) {
      const values = g.outline!.segments.flatMap(segment => Object.entries(segment)
        .filter(([key, value]) => key.startsWith(axis) && typeof value === "number")
        .map(([, value]) => (Number(value) - (axis === "x" ? g.matrix[4] : g.baselineY)) / g.fontSize));
      const reference = e.outline.flatMap(segment => Object.entries(segment)
        .filter(([key, value]) => key.startsWith(axis) && typeof value === "number").map(([, value]) => Number(value)));
      assert.ok(Math.abs(Math.min(...values) - Math.min(...reference)) < 0.0002, `${g.unicode} ${axis} outline minimum`);
      assert.ok(Math.abs(Math.max(...values) - Math.max(...reference)) < 0.0002, `${g.unicode} ${axis} outline maximum`);
    }
  }
  assert.equal(display.paths.length, sample.paths.length);
  for (const [i, path] of display.paths.entries()) {
    const rect = path.segments[0]!, oracle = sample.paths[i]!;
    assert.equal(rect.kind, "rect");
    if (rect.kind === "rect") {
      assert.equal(rect.x, oracle.segments[0]!.x);
      assert.equal(rect.width, 144);
      assert.equal(rect.height, 0.5);
      assert.ok(Math.abs(rect.y - oracle.segments[0]!.y!) < 0.1);
    }
  }
});

for (const kind of ["footnote", "endnote"] as const)
for (const scope of ["direct", "character", "paragraph"])
for (const reset of [false, true])
it(`wraps mixed ${kind} text with ${scope} complex bold and reset=${reset}`, async () => {
  const phrase = "سلام שלום ABC ", text = phrase.repeat(24).trim();
  const input = note(kind, '<w:rFonts w:ascii="Arial" w:cs="DejaVu Sans"/><w:sz w:val="22"/>' + (reset ? '<w:bCs w:val="0"/>' : scope === "direct" ? '<w:bCs/>' : ""),
    scope === "direct" ? "" : '<w:bCs/>', scope, text);
  const pdf = await convert(input, "file");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const complex = glyphs.filter(g => g.fontName.includes("DejaVu") && g.unicode.trim());
  assert.ok(new Set(complex.map(g => g.baselineY)).size > 2);
  assert.ok(complex.every(g => g.fontName.endsWith(reset ? "DejaVuSans" : "DejaVuSans-Bold")));
  assert.ok(glyphs.filter(g => "ABC".includes(g.unicode) && g.fontName.includes("LiberationSans")).every(g => g.fontName.includes("Bold") === (scope !== "direct")));
  assert.equal(complex.length, 24 * 7, "all shaped Arabic and Hebrew glyphs survive wrapping");
  for (const glyph of complex) assert.ok(glyph.matrix[4] >= 54 && glyph.matrix[4] + glyph.advanceWidth <= 558.05);
});
for (const route of ["sync", "async"] as const)
for (const text of ["سلام", "שלום"])
it(`combines complex bold and italic in ${text} notes (${route})`, async () => {
  const input = note("footnote", '<w:rFonts w:ascii="Arial"/><w:bCs/><w:iCs/>', "", "character", text);
  const pdf = await convert(input, route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.fontName.includes("DejaVu"));
  assert.equal(glyphs.map(g => g.unicode).join(""), text);
  for (const glyph of glyphs) {
    assert.equal(glyph.fontName, text === "سلام" ? "DejaVuSans-Bold" : "DejaVuSans-BoldOblique");
    assert.ok(Math.abs(glyph.matrix[2] - (text === "سلام" ? 0.3462535606 : 0)) < 0.00001);
    assert.ok(glyph.outline?.segments.length);
  }
});
