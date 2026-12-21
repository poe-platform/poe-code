import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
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
  return {text: glyph.unicode, matrix: glyph.matrix.map(value => Math.round(value * 1000) / 1000), size: glyph.fontSize, font: glyph.fontName, color: glyph.color, width: Math.round(glyph.advanceWidth * 1000) / 1000};
}
// Recorded LibreOffice WASM 24.8.8.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: Arial double-strike centers
// are 7.1/4.7pt above baseline at 24pt, 3.5/2.2pt at 12pt.
for (const route of ["command", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`preserves ${kind} double strike variants (${route})`, async t => {
  const plain = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-double-strike/double-strike-context-next-${kind}-plain.docx`, import.meta.url)));
  const control = (await convert(plain, route)).getPage(0).evaluateDisplayList();
  for (const variant of ["plain", "direct", "off", "inherited", "reset", "small", "single"]) {
    await t.test(`preserves ${kind} double strike ${variant} (${route})`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-double-strike/double-strike-context-next-${kind}-${variant}.docx`, import.meta.url)));
      const pdf = await convert(input, route), display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(pdf.pageCount, 1);
      const start = display.glyphs.findIndex(g => g.unicode === "H");
      const target = display.glyphs.slice(start, start + 5);
      assert.equal(target.map(g => g.unicode).join(""), "HH HH");
      const count = ["plain", "off", "reset"].includes(variant) ? 0 : variant === "single" ? 1 : 2;
      const strokes = display.paths.filter(path => path.segments[0]?.kind === "move" && path.segments[0].y > target[0]!.baselineY && path.segments[0].y < target[0]!.baselineY + target[0]!.fontSize / 2);
      assert.equal(strokes.length === 0, count === 0);
      for (const glyph of target) {
        assert.equal(glyph.fontSize, variant === "small" ? 12 : 24);
        const covering = strokes.filter(path => {
          const [left, right] = path.segments;
          // Ordinary note strikes retain layout origins; LTR glyph paint is
          // shifted by one 720dpi device pixel. Only generated labels move.
          return left?.kind === "move" && right?.kind === "line" && left.x <= glyph.matrix[4] - 0.1 + 0.001 && right.x >= glyph.matrix[4] - 0.1 + glyph.advanceWidth - 0.001;
        });
        assert.equal(covering.length, count, "full glyph and space coverage");
        for (const [index, path] of covering.entries()) {
          const start = path.segments[0]!, end = path.segments[1]!;
          assert.ok("x" in start && "y" in start && "x" in end);
          assert.ok(start.x <= glyph.matrix[4] - 0.1 + 0.001 && end.x >= glyph.matrix[4] - 0.1 + glyph.advanceWidth - 0.001, "full layout coverage including spaces");
          if (count === 2) {
            assert.equal(path.strokeWidth, variant === "small" ? 0.4 : 0.8);
            assert.ok(Math.abs(start.y - glyph.baselineY - (variant === "small" ? [3.5, 2.2] : [7.1, 4.7])[index]!) < 0.001);
          }
          assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
        }
      }
      if (variant !== "small") {
        assert.deepEqual(display.glyphs.map(geometry), control.glyphs.map(geometry));
        assert.deepEqual(display.paths.filter(path => !strokes.includes(path)), control.paths, "note separator is unchanged");
      }
    });
  }
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "invalid value", "input limit", "output limit", "cancellation", "storage"] as const)
it(`keeps ${kind} double-strike conversion bounded and atomic (${failure})`, async t => {
  const input = failure === "invalid value" ? note(kind, '<w:dstrike w:val="invalid"/>') : new Uint8Array(await readFile(new URL(`./fixtures/docx-note-double-strike/double-strike-context-next-${kind}-direct.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("existing PDF");
  let injected = false, largestRead = 0, largestWrite = 0, opened = 0;
  const scratch = new Set<unknown>(), read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    largestRead = Math.max(largestRead, length); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    if (new TextDecoder().decode(bytes).includes("0.8 w")) {
      // Exercise caller-owned backing even when this fixture fits in the cache.
      await this.prepare();
      injected = true;
      if (failure === "cancellation") controller.abort();
      if (failure === "storage") throw new Error("double-strike storage failed");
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
    if (failure !== "input limit" && failure !== "invalid value") {
      assert.ok(injected, "double-strike paint was reached");
      assert.ok(opened > 0, "caller-owned anonymous storage used");
    }
    assert.equal(scratch.size, 0, "all temporary handles released");
    assert.ok(largestRead <= 16384, `read ${largestRead}`);
    assert.ok(largestWrite <= 16384, `write ${largestWrite}`);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", properties: string, definitions = "", paragraph = "", family = "Arial", size = 24, text = "HH HH") {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Body")}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="6000" w:h="15840"/></w:sectPr></w:body></w:document>`,
    "word/styles.xml": `<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${definitions}</w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${namespace}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${run("Before")}${run(text, '<w:color w:val="FF0000"/>' + properties)}${run("After")}</w:p></w:${kind}></w:${kind}s>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const route of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
for (const size of [12, 24])
it(`${kind} double strike retains inheritance, resets and neighbors at ${size}pt (${route})`, async () => {
  const style = (id: string, properties: string, base = "", type = "character") => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${base ? `<w:basedOn w:val="${base}"/>` : ""}<w:rPr>${properties}</w:rPr></w:style>`;
  const control = (await convert(note(kind, "", "", "", "Arial", size), route)).getPage(0).evaluateDisplayList();
  for (const [properties, definitions, paragraph, target, surrounding] of [
    ["", "", "", 0, 0],
    ["<w:dstrike/>", "", "", 2, 0],
    ['<w:dstrike w:val="false"/>', "", "", 0, 0],
    ['<w:rStyle w:val="Target"/>', style("Base", "<w:dstrike/>") + style("Target", "", "Base"), "", 2, 0],
    ['<w:rStyle w:val="Target"/><w:dstrike w:val="0"/>', style("Target", "<w:dstrike/>"), "", 0, 0],
    ["<w:strike/>", "", "", 1, 0],
    ['<w:strike/><w:dstrike w:val="off"/>', "", "", 1, 0],
    ['<w:dstrike/><w:strike w:val="off"/>', "", "", 2, 0],
    ["", style("Base", "<w:dstrike/>", "", "paragraph") + style("Note", "", "Base", "paragraph"), '<w:pStyle w:val="Note"/>', 2, 2],
    ['<w:dstrike w:val="false"/>', style("Note", "<w:dstrike/>", "", "paragraph"), '<w:pStyle w:val="Note"/>', 0, 2]
  ] as const) {
    const display = (await convert(note(kind, properties, definitions, paragraph, "Arial", size), route)).getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs.map(geometry), control.glyphs.map(geometry));
    const start = display.glyphs.findIndex(g => g.unicode === "H"), end = display.glyphs.map(g => g.unicode).join("").indexOf("After");
    const before = display.glyphs.map(g => g.unicode).join("").indexOf("Before");
    for (const [index, glyph] of display.glyphs.entries()) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = display.paths.filter(path => {
        const [left, right] = path.segments;
        return left?.kind === "move" && right?.kind === "line" && left.x <= middle && right.x >= middle
          && left.y > glyph.baselineY && left.y < glyph.baselineY + glyph.fontSize / 2;
      });
      assert.equal(strokes.length, index >= start && index < end ? target : index >= before - 1 ? surrounding : 0, `${properties}: ${index} ${glyph.unicode}`);
    }
  }
});
for (const route of ["command", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
// Bundled cros-extra Caladea bold: 290-unit position, 76-unit thickness, 1000 units/em.
for (const [family, offsets, width] of [["Courier New", [6.7, 3.4], 1.1], ["Cambria", [7.3, 3.4], 1.3]] as const)
it(`${kind} double strike follows selected font, wrapping and raised baseline (${family}, ${route})`, async () => {
  const properties = `<w:position w:val="4"/><w:color w:val="FF0000"/>${family === "Cambria" ? "<w:b/>" : ""}`;
  const text = "HH HH HH HH HH HH";
  const display = (await convert(note(kind, properties + "<w:dstrike/>", "", "", family, 24, text), route)).getPage(0).evaluateDisplayList();
  const control = (await convert(note(kind, properties, "", "", family, 24, text), route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs.map(geometry), control.glyphs.map(geometry));
  const target = display.glyphs.filter(g => g.unicode === "H");
  assert.ok(new Set(target.map(g => g.baselineY)).size > 1);
  assert.deepEqual(display.paths.filter(p => p.strokeColor?.r !== 1), control.paths);
  for (const glyph of target) {
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    const strokes = display.paths.filter(path => {
      const [left, right] = path.segments;
      return left?.kind === "move" && right?.kind === "line" && left.x <= middle && right.x >= middle
        && left.y > glyph.baselineY && left.y < glyph.baselineY + glyph.fontSize / 2;
    });
    assert.equal(strokes.length, 2);
    for (const [index, path] of strokes.entries()) {
      const start = path.segments[0]!;
      assert.ok("y" in start);
      assert.ok(Math.abs(start.y - glyph.baselineY - offsets[index]!) < 0.001);
      assert.equal(path.strokeWidth, width);
      assert.deepEqual(path.strokeColor, {r: 1, g: 0, b: 0});
    }
  }
});
