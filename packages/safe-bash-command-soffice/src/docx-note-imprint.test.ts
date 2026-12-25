import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph, type PdfEvaluatedPath } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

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
function geometry(glyph: PdfPlacedGlyph) {
  return {text: glyph.unicode, matrix: glyph.matrix.map((value, coordinate) => coordinate === 4 ? 0 : Math.round(value * 1e6) / 1e6), size: glyph.fontSize, font: glyph.fontName, width: Math.round(glyph.advanceWidth * 1e6) / 1e6};
}
function imprintContour(path: PdfEvaluatedPath, glyph: PdfPlacedGlyph, offset: number, color = 0) {
  assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)), [color, color, color]);
  const foreground = glyph.outline!;
  assert.equal(path.segments.length, foreground.segments.length);
  for (const [index, segment] of path.segments.entries()) {
    const original = foreground.segments[index]!;
    assert.equal(segment.kind, original.kind);
    for (const key of ["x", "x1", "x2", "y", "y1", "y2"] as const) {
      if (key in segment && key in original) {
        const value = (segment as unknown as Record<string, number>)[key]!;
        const expected = (original as unknown as Record<string, number>)[key]! + (key.startsWith("x") ? offset : -offset);
        assert.ok(Math.abs(value - expected) < 0.001, `${index}/${key}: ${value} != ${expected}`);
      }
    }
  }
}

function imprintGlyph(shadow: PdfPlacedGlyph, foreground: PdfPlacedGlyph, offset: number, color = 0) {
  assert.equal(shadow.charCode, foreground.charCode);
  assert.equal(shadow.fontName, foreground.fontName);
  assert.equal(shadow.fontSize, foreground.fontSize);
  assert.deepEqual(Object.values(shadow.color).map(value => Math.round(value * 255)), [color, color, color]);
  assert.ok(Math.abs(shadow.matrix[4] - foreground.matrix[4] - offset) < 0.001);
  assert.ok(Math.abs(shadow.baselineY - foreground.baselineY + offset) < 0.001);
}

// LibreOffice WASM 24.8.8 (converter 2.7.2): engraving paints black relief
// 0.3pt left/up before white foreground at both 12pt and 24pt.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const variant of route === "command" || route === "sync" ? ["plain", "direct", "off", "inherited", "reset", "small"] : ["direct"])
it(`preserves ${kind} imprint ${variant} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-imprint/imprint-context-next-${kind}-${variant}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.extractText().split("HH HH").length, 2, "authored text occurs once");
  const target = display.glyphs.filter(g => g.unicode === "H" && g.actualText !== "");
  assert.equal(target.length, 4);
  for (const glyph of target) {
    assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
    assert.deepEqual(glyph.color, ["plain", "off", "reset"].includes(variant) ? {r: 0, g: 0, b: 0} : {r: 1, g: 1, b: 1});
  }
  for (const glyph of display.glyphs.filter(g => g.unicode !== "H" && g.unicode !== " " && g.actualText !== "")) assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
  const imprints = display.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "move"));
  const shadows = display.glyphs.filter(g => g.unicode === "H" && g.actualText === "");
  assert.equal(shadows.length + imprints.length, ["plain", "off", "reset"].includes(variant) ? 0 : 4);
  for (const [index, shadow] of shadows.entries()) imprintGlyph(shadow, target[index]!, -0.3);
  for (const [index, path] of imprints.entries()) {
    imprintContour(path, target[index]!, -0.3);
    assert.ok(display.operations!.findIndex(op => op.value === path) < display.operations!.findIndex(op => op.value === target[index]), "imprint paints before foreground");
  }
  if (variant !== "small") {
    const plain = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-imprint/imprint-context-next-${kind}-plain.docx`, import.meta.url)));
    const glyphs = display.glyphs.filter(g => g.actualText !== ""), control = (await convert(plain, route)).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(geometry), control.map(geometry));
    glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - control[index]!.matrix[4]) <= 0.100001));
  }
});
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} imprint conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-imprint/imprint-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("imprint storage failed");
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); opened++; scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "input limit" || failure === "output limit") await assert.rejects(operation, {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, failure === "none" ? 0 : 1);
    if (failure !== "input limit") {
      assert.ok(injected, "imprint paint was reached");
      if (failure === "none") assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", imprint: boolean, properties = "") {
  const run = (text: string, effect = "") => `<w:r><w:rPr>${properties}${effect}</w:rPr><w:t>${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:p><w:r><w:t>Following</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("AA")}${run("HH", (imprint ? '<w:imprint/>' : '') + (properties ? '<w:color w:val="CC0000"/>' : ''))}${run("ZZ")}${run("HH", (imprint ? '<w:rStyle w:val="Imprint"/>' : '') + (properties ? '<w:color w:val="CC0000"/>' : ''))}${run("ZZ", '<w:rStyle w:val="Imprint"/><w:imprint w:val="off"/>')}</w:p><w:p>${run("Next")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Imprint"><w:name w:val="Imprint"/><w:rPr><w:imprint/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const properties of ["", '<w:spacing w:val="-20"/><w:w w:val="50"/><w:position w:val="6"/>', '<w:spacing w:val="20"/><w:w w:val="150"/><w:position w:val="-6"/>'])
it(`${kind} imprint preserves neighboring styles, geometry and foreground color (${route}, ${properties})`, async () => {
  const pdf = await convert(note(kind, true, properties), route), plain = await convert(note(kind, false, properties), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.actualText !== ""), control = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(geometry), control.map(geometry));
  // Effect portions round horizontal paint origins on the 720-DPI grid.
  glyphs.forEach((glyph, index) => assert.ok(Math.abs(glyph.matrix[4] - control[index]!.matrix[4]) <= 0.100001));
  if (!properties) {
    // Recorded LibreOffice WASM 24.8.8 origins retain the named reset boundary.
    for (const [actual, expected] of [
      [glyphs, [85.45, 101.434, 117.45, 134.778, 152.1, 166.74, 181.4, 198.728, 216.05, 230.69]],
      [control, [85.45, 101.434, 117.418, 134.746, 152.074, 166.714, 181.354, 198.682, 216.1, 230.74]]
    ] as const) {
      const letters = actual.filter(glyph => ["A", "H", "Z"].includes(glyph.unicode));
      assert.equal(letters.length, expected.length);
      assert.deepEqual(letters.map(glyph => Math.round((glyph.matrix[4] + (kind === "endnote" ? 8 : 0)) * 1000) / 1000), expected);
    }
  }
  const display = pdf.getPage(0).evaluateDisplayList();
  for (const [index, glyph] of glyphs.entries()) assert.deepEqual(glyph.color, glyph.unicode === "H" && !properties ? {r: 1, g: 1, b: 1} : control[index]!.color);
  const target = glyphs.filter(glyph => glyph.unicode === "H");
  const imprints = display.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "move"));
  const shadows = display.glyphs.filter(g => g.unicode === "H" && g.actualText === "");
  assert.equal(shadows.length + imprints.length, 4, "adjacent runs and explicit reset have no imprint");
  for (const [index, shadow] of shadows.entries()) imprintGlyph(shadow, target[index]!, -0.3, properties ? 192 : 0);
  for (const [index, path] of imprints.entries()) imprintContour(path, target[index]!, -0.3, properties ? 192 : 0);
});
