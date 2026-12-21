import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import reference from "./fixtures/docx-note-active-ics/wasm.json" with {type: "json"};
import outlines from "./fixtures/docx-note-active-ics/outlines.json" with {type: "json"};
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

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
// renders identical glyphs with and without dormant iCs.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`preserves the supplied Latin ${kind} display list (${route})`, async () => {
  const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-note-ics/${name}.docx`, import.meta.url)));
  const actual = await convert(await fixture(`note-ctl-gate-${kind}-iCs`), route);
  const control = await convert(await fixture(`script-context-reduced-${kind}-latin`), route);
  assert.equal(actual.pageCount, control.pageCount);
  for (let page = 0; page < actual.pageCount; page++)
    assert.deepEqual(actual.getPage(page).evaluateDisplayList(), control.getPage(page).evaluateDisplayList());
});
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", properties: string, inherited = "", scope = "character", text = "café Abc xyz") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${scope === "paragraph" ? '<w:pStyle w:val="Derived"/>' : ""}</w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:rPr>${scope === "character" ? '<w:rStyle w:val="Derived"/>' : ""}${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="${scope}" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:rFonts w:ascii="Courier New"/><w:b/><w:sz w:val="28"/>${inherited}</w:rPr></w:style><w:style w:type="${scope}" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const kind of ["footnote", "endnote"] as const)
for (const value of [undefined, "0", "1", "false", "true", "off", "on"])
it(`${kind} iCs ${value ?? "implicit"} preserves the complete plain display list`, async () => {
  const properties = `<w:iCs${value === undefined ? "" : ` w:val="${value}"`}/>`;
  const actual = await convert(note(kind, properties), "command");
  const control = await convert(note(kind, ""), "command");
  assert.deepEqual(actual.getPage(0).evaluateDisplayList(), control.getPage(0).evaluateDisplayList());
});
for (const kind of ["footnote", "endnote"] as const)
for (const scope of ["character", "paragraph"])
for (const value of ["true", "false"])
it(`${kind} preserves inherited iCs ${value} and direct reset in ${scope} styles`, async () => {
  const control = await convert(note(kind, "", "", scope), "sync");
  for (const direct of ["", '<w:iCs w:val="false"/>']) {
    const actual = await convert(note(kind, direct, `<w:iCs w:val="${value}"/>`, scope), "sync");
    assert.deepEqual(actual.getPage(0).evaluateDisplayList(), control.getPage(0).evaluateDisplayList());
  }
});
for (const kind of ["footnote", "endnote"] as const)
it(`${kind} still rejects unsupported structures alongside iCs`, () => {
  const input = note(kind, '<w:iCs/><w:unsupported/>'), previous = encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} content: unsupported`), result.stderr);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`${kind} iCs preserves input and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = note(kind, '<w:rFonts w:ascii="Arial"/><w:iCs/>', "", "character", "ABC אבג سلام DEF"), previous = encode("existing PDF");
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
it(`${kind} iCs preserves bounded storage and atomic output: ${failure}`, async () => {
  // Force backing-store IO beyond both published and current retained caches.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(note(kind, '<w:rFonts w:ascii="Arial"/><w:iCs/>', "", "character", "ABC אבג سلام DEF"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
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
    const text = PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    assert.ok(text.includes("אבג") && text.includes("سلام"));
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
it(`rejects active ${kind} complex italic (${scope}, ${text}, ${route}) atomically`, async () => {
  const input = note(kind, scope === "direct" ? "<w:iCs/>" : "", scope === "direct" ? "" : "<w:iCs/>", scope, text);
  const previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const args = ["--convert-to", "pdf", "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} content: iCs`), result.stderr);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
});
for (const property of ["cs", "rtl"])
it(`keeps unsupported ${property} note semantics rejected`, () => {
  const files = new Map([["/input.docx", note("footnote", `<w:iCs/><w:${property} w:val="1"/>`)]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 1);
});
for (const kind of ["footnote", "endnote"] as const)
it(`keeps ${kind} Western italic independent of complex italic resets`, async () => {
  for (const western of ["0", "1"]) {
    const control = await convert(note(kind, `<w:i w:val="${western}"/>`), "sync");
    for (const complex of ["0", "1"]) {
      const actual = await convert(note(kind, `<w:i w:val="${western}"/><w:iCs w:val="${complex}"/>`), "sync");
      const display = actual.getPage(0).evaluateDisplayList();
      assert.deepEqual(display, control.getPage(0).evaluateDisplayList());
      const text = display.glyphs.map(g => g.unicode).join("");
      assert.equal(display.glyphs[text.indexOf("café")]!.fontName.includes("Italic"), western === "1");
    }
  }
});

// Actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Contours are relative to each glyph origin.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const script of ["hebrew", "arabic"] as const)
if (route === "command" || route === "sync" || (kind === "footnote" && script === "hebrew"))
it(`renders active ${script} italic ${kind} against WASM (${route})`, async () => {
  const controls = new Map<string, ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>>();
  for (const mode of ["on", "off", "inherit", "reset"] as const) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-active-ics/${kind}-${script}-${mode}.docx`, import.meta.url)));
    const pdf = await convert(input, route);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    if (mode === "on" || mode === "off") controls.set(mode, display);
    else assert.deepEqual(display, controls.get(mode === "inherit" ? "on" : "off"), "inherited/reset display list matches the direct control");
    const expected = reference[`${kind}-${script}-${mode === "on" || mode === "inherit" ? "on" : "off"}`];
    if (kind === "footnote") {
      const separator = display.paths[0]!.segments[0]!;
      assert.equal(separator.kind, "rect");
      if (separator.kind === "rect") {
        assert.equal(separator.x, 90); assert.equal(separator.width, 144); assert.equal(separator.height, 0.5);
        assert.ok(Math.abs(separator.y - expected.paths[0]!.segments[0]!.y!) < 0.01);
      }
    }
    // PDF text operators may list RTL glyphs in logical or visual order.
    const visual = (a: {matrix: readonly number[]}, b: {matrix: readonly number[]}) => Math.abs(a.matrix[5]! - b.matrix[5]!) > 1 ? b.matrix[5]! - a.matrix[5]! : a.matrix[4]! - b.matrix[4]!;
    // The fixture body has a separately tracked reference-layout difference.
    const actual = display.glyphs.slice("Before 1after.Second body paragraph.".length).filter(g => g.unicode.trim()).sort(visual);
    const recorded = expected.glyphs.slice("Before 1after.Second body paragraph.".length).filter(g => g.text.trim()).sort(visual);
    assert.equal(actual.length, recorded.length);
    for (const [i, glyph] of actual.entries()) {
      const target = recorded[i]!;
      const label = `${kind} ${script} ${mode} glyph ${i} ${glyph.unicode}`;
      assert.equal(glyph.unicode, target.text, label);
      assert.ok(glyph.fontName.endsWith(target.font), `${label} font`);
      assert.equal(glyph.fontSize, target.size, `${label} size`);
      for (let j = 0; j < 6; j++) assert.ok(Math.abs(glyph.matrix[j]! - target.matrix[j]!) < (j < 4 ? 0.00001 : j === 4 ? 0.6 : 0.25), `${label} matrix ${j}: ${glyph.matrix[j]} vs ${target.matrix[j]}`);
      if (!glyph.fontName.includes("DejaVu")) continue;
      const key = `${target.font}:${target.matrix[2] ? "italic" : "regular"}:${target.text}` as keyof typeof outlines;
      const segments = glyph.outline!.segments;
      const contour = outlines[key];
      assert.ok(contour, `${label} recorded contour`);
      assert.equal(segments.length, contour.length, `${label} contour length`);
      for (const [index, segment] of segments.entries()) {
        for (const [coordinate, value] of Object.entries(segment)) {
          const wanted = (contour[index] as Record<string, string | number>)[coordinate];
          if (typeof value !== "number") assert.equal(value, wanted, `${label} contour operation`);
          else assert.ok(Math.abs(value - glyph.matrix[coordinate.startsWith("x") ? 4 : 5] - Number(wanted)) < 0.002, `${label} contour ${index} ${coordinate}`);
        }
      }
    }
  }
});

for (const kind of ["footnote", "endnote"] as const)
for (const scope of ["character", "paragraph"])
for (const route of ["command", "sync"] as const)
it(`wraps mixed ${kind} italic and resets inherited ${scope} style (${route})`, async () => {
  const text = "ABC אבג سلام DEF ".repeat(12);
  const western = '<w:rFonts w:ascii="Arial"/><w:i/>';
  const control = (await convert(note(kind, western, "", scope, text), route)).getPage(0).evaluateDisplayList();
  const active = (await convert(note(kind, western, "<w:iCs/>", scope, text), route)).getPage(0).evaluateDisplayList();
  const reset = (await convert(note(kind, western + '<w:iCs w:val="0"/>', "<w:iCs/>", scope, text), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(reset, control, "explicit reset preserves regular contours and placement");
  const hebrew = active.glyphs.filter(g => g.unicode === "א");
  assert.equal(hebrew.length, 12);
  assert.ok(new Set(hebrew.map(g => g.baselineY)).size >= 3, "complex italic wraps into multiple lines");
  assert.ok(hebrew.every(g => g.fontName === "DejaVuSans-Oblique" && g.matrix[2] === 0));
  const arabic = active.glyphs.filter(g => g.unicode === "لا");
  assert.equal(arabic.length, 12, "Arabic joining survives mixed-script wrapping");
  assert.ok(arabic.every(g => g.fontName === "DejaVuSans" && Math.abs(g.matrix[2] - 0.3462535606) < 0.00001));
  const latin = (display: typeof active) => display.glyphs.filter(g => g.unicode === "A").map(g => [g.fontName, g.fontSize, g.matrix[2]]);
  assert.deepEqual(latin(active), latin(control), "Western italic remains independent");
});
