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
  return {text: glyph.unicode, matrix: glyph.matrix.map(value => Math.round(value * 1e6) / 1e6), size: glyph.fontSize, font: glyph.fontName, width: Math.round(glyph.advanceWidth * 1e6) / 1e6};
}
function embossContour(path: PdfEvaluatedPath, glyph: PdfPlacedGlyph, offset: number, color = 0) {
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

function embossGlyph(shadow: PdfPlacedGlyph, foreground: PdfPlacedGlyph, offset: number, color = 0) {
  assert.equal(shadow.charCode, foreground.charCode);
  assert.equal(shadow.fontName, foreground.fontName);
  assert.equal(shadow.fontSize, foreground.fontSize);
  assert.deepEqual(Object.values(shadow.color).map(value => Math.round(value * 255)), [color, color, color]);
  assert.ok(Math.abs(shadow.matrix[4] - foreground.matrix[4] - offset) < 0.001);
  assert.ok(Math.abs(shadow.baselineY - foreground.baselineY + offset) < 0.001);
}

// LibreOffice WASM 24.8.8 (converter 2.7.2): black relief is displaced
// 0.3pt right/down at both 12pt and 24pt, followed by white foreground.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const variant of route === "command" || route === "sync" ? ["plain", "direct", "off", "inherited", "reset", "small"] : ["direct"])
it(`preserves ${kind} emboss ${variant} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-emboss/emboss-context-next-${kind}-${variant}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.equal(page.extractText().split("HH HH").length, 2, "authored text occurs once");
  const target = display.glyphs.filter(g => g.unicode === "H" && g.actualText !== "");
  assert.equal(target.length, 4);
  const active = ["direct", "inherited", "small"].includes(variant);
  for (const glyph of target) {
    assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
    assert.deepEqual(glyph.color, active ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
    assert.equal(glyph.fontName.replaceAll("-", ""), "LiberationSans");
  }
  const embosss = display.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "move"));
  const shadows = display.glyphs.filter(g => g.unicode === "H" && g.actualText === "");
  assert.equal(shadows.length + embosss.length, active ? 4 : 0);
  for (const [index, shadow] of shadows.entries()) embossGlyph(shadow, target[index]!, 0.3);
  for (const [index, path] of embosss.entries()) {
    embossContour(path, target[index]!, 0.3);
    assert.ok(display.operations!.findIndex(op => op.value === path) < display.operations!.findIndex(op => op.value === target[index]), "emboss paints before foreground");
  }
  if (variant !== "small") {
    const plain = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-emboss/emboss-context-next-${kind}-plain.docx`, import.meta.url)));
    assert.deepEqual(display.glyphs.filter(g => g.actualText !== "").map(geometry), (await convert(plain, route)).getPage(0).evaluateDisplayList().glyphs.map(geometry));
  }
});
for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} emboss conversion bounded and atomic (${failure})`, async t => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-emboss/emboss-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("/Artifact")) {
      // Force spill storage even when this small fixture fits in the page cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("emboss storage failed");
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
      assert.ok(injected, "emboss paint was reached");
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
function note(kind: "footnote" | "endnote", emboss: boolean, properties = "") {
  let bookmark = 0;
  // Keep the control's formatting portions separate too: completed note
  // portions round independently, even when their visible color is identical.
  const run = (text: string, effect = "") => `<w:bookmarkStart w:id="${bookmark}" w:name="run${bookmark++}"/><w:r><w:rPr>${properties}${effect}</w:rPr><w:t>${text}</w:t></w:r><w:bookmarkEnd w:id="${bookmark - 1}"/>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:p><w:r><w:t>Following</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run("AA")}${run("HH", (emboss ? '<w:emboss/>' : '') + (properties ? '<w:color w:val="CC0000"/>' : ''))}${run("ZZ")}${run("HH", (emboss ? '<w:rStyle w:val="Emboss"/>' : '') + (properties ? '<w:color w:val="CC0000"/>' : ''))}${run("ZZ", '<w:rStyle w:val="Emboss"/><w:emboss w:val="off"/>')}</w:p><w:p>${run("Next")}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Emboss"><w:name w:val="Emboss"/><w:rPr><w:emboss/></w:rPr></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const properties of ["", '<w:spacing w:val="-20"/><w:w w:val="50"/><w:position w:val="6"/>', '<w:spacing w:val="20"/><w:w w:val="150"/><w:position w:val="-6"/>'])
it(`${kind} emboss preserves neighboring styles, geometry and foreground color (${route}, ${properties})`, async () => {
  const pdf = await convert(note(kind, true, properties), route), plain = await convert(note(kind, false, properties), route);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.actualText !== ""), control = plain.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs.map(geometry), control.map(geometry));
  const display = pdf.getPage(0).evaluateDisplayList();
  const target = glyphs.filter(glyph => glyph.unicode === "H");
  for (const glyph of glyphs) assert.deepEqual(glyph.color, glyph.unicode === "H" ? properties ? {r: 0.8, g: 0, b: 0} : {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
  const embosss = display.paths.filter(path => path.fillColor && path.segments.some(segment => segment.kind === "move"));
  const shadows = display.glyphs.filter(g => g.unicode === "H" && g.actualText === "");
  assert.equal(shadows.length + embosss.length, 4, "adjacent runs and explicit reset have no emboss");
  for (const [index, shadow] of shadows.entries()) embossGlyph(shadow, target[index]!, 0.3, properties ? 192 : 0);
  for (const [index, path] of embosss.entries()) embossContour(path, target[index]!, 0.3, properties ? 192 : 0);
});
