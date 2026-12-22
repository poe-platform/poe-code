import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {CosByteLexer, dictGet, parseContentOperators, PdfDocument, type PdfPlacedGlyph} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import {RetainedPdf} from "./retained-pdf-storage.js";
import recorded from "./fixtures/docx-shaped-shadow/foreground.json" with {type: "json"};

const geometry = (g: PdfPlacedGlyph) => ({unicode: g.unicode, charCode: g.charCode, font: g.fontName, size: g.fontSize,
  matrix: g.matrix, color: g.color, advance: g.advanceWidth, actualText: g.actualText ?? null, renderMode: g.renderMode ?? 0});

function textStateErrors(bytes: Uint8Array) {
  const lexer = new CosByteLexer(bytes), operators: string[] = [];
  const errors: {index?: number; error: string; context?: string[]}[] = [];
  let inText = false;
  for (let token = lexer.nextToken(); token; token = lexer.nextToken()) {
    if (token.kind !== "keyword") continue;
    const index = operators.length;
    operators.push(token.value);
    if (token.value === "BT") {
      if (inText) errors.push({index, error: "nested BT", context: operators.slice(-8)});
      inText = true;
    }
    if (token.value === "ET") {
      if (!inText) errors.push({index, error: "unmatched ET", context: operators.slice(-8)});
      inText = false;
    }
    if (["m", "l", "c", "v", "y", "h", "re", "W", "W*", "n", "S", "s", "f", "F", "f*", "B", "B*", "b", "b*", "Do"].includes(token.value) && inText)
      errors.push({index, error: `${token.value} inside text`, context: operators.slice(-8)});
  }
  if (inText) errors.push({error: "unclosed text"});
  return errors;
}

// Exact DOCX inputs qualified with LibreOffice WASM 24.8.8 / Matbee 2.7.2.
// Its shadows use the foreground font and transform, with no extra drawings.
// Record our existing foreground independently: omitted wrapping spaces and
// different cluster/layout choices and existing shadow offsets are preserved.
for (const sync of [false, true]) for (const sample of recorded)
it(`paints shaped shadow glyphs without changing foreground (${sample.id}, sync ${sync})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-shaped-shadow/${sample.id}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]), original = input.slice();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList(), expected = sample.modes[sync ? "sync" : "command"];
    assert.equal(page.extractText(), expected.text, "one authored semantic copy, including clusters");
    assert.equal(display.glyphs.length, expected.glyphs.length + expected.shadows.length, "each admitted shadow remains a glyph");
    assert.deepEqual(display.paths, expected.paths, "ordinary shadows add no outline paths");
    let cursor = 0;
    for (const [index, originalGlyph] of expected.glyphs.entries()) {
      const target = expected.shadows.find(shadow => shadow.index === index);
      const shadow = target ? display.glyphs[cursor++]! : undefined;
      const glyph = display.glyphs[cursor++]!;
      assert.deepEqual(geometry(glyph), originalGlyph, `foreground ${index}`);
      if (shadow && target) {
        assert.equal(shadow.actualText, "");
        assert.equal(shadow.charCode, glyph.charCode);
        assert.equal(shadow.unicode, glyph.unicode);
        assert.equal(shadow.fontName, glyph.fontName);
        assert.equal(shadow.fontSize, glyph.fontSize);
        // The same glyph and linear matrix retain font advances. A reader's
        // subtraction of translated endpoints can differ in its final bits.
        assert.deepEqual(shadow.matrix.slice(0, 4), glyph.matrix.slice(0, 4));
        assert.ok(Math.abs(shadow.matrix[4] - glyph.matrix[4] - target.dx) < 1e-9);
        assert.ok(Math.abs(shadow.matrix[5] - glyph.matrix[5] - target.dy) < 1e-9);
        assert.deepEqual(shadow.color, {r: target.gray, g: target.gray, b: target.gray});
        assert.equal(shadow.renderMode ?? 0, 0, "filled shadow even for outlined foreground");
        assert.ok(display.operations!.findIndex(op => op.value === shadow) < display.operations!.findIndex(op => op.value === glyph));
      }
    }
    const streams = [page.getRawContentStream()];
    for (const {value} of pdf.cos.objects.values()) {
      if (value.kind !== "stream") continue;
      const subtype = dictGet(value.dict, "Subtype");
      if (subtype?.kind === "name" && subtype.decoded === "Form") streams.push(pdf.cos.decodeStream(value));
    }
    let artifactShows = 0;
    for (const [streamIndex, bytes] of streams.entries()) {
      // The retained note caller already leaves this page unbalanced. Keep its
      // exact diagnostic; every Form and every other page must remain valid.
      assert.deepEqual(textStateErrors(bytes), !sync && sample.id === "footnote-bidi-on" && streamIndex === 0 ? [
        {index: 219, error: "unmatched ET", context: ["q", "g", "G", "w", "re", "B", "Q", "ET"]},
        {error: "unclosed text"}
      ] : []);
      const marked: boolean[] = [];
      for (const op of parseContentOperators(bytes)) {
        if (op.operator === "BDC" || op.operator === "BMC") {
          const [tag, properties] = op.operands;
          const artifact = tag?.kind === "name" && tag.decoded === "Artifact";
          if (artifact) {
            const actualText = properties?.kind === "dict" ? dictGet(properties, "ActualText") : undefined;
            assert.equal(actualText?.kind, "string", "decorative glyphs have explicit ActualText");
            if (actualText?.kind === "string") assert.equal(actualText.bytes.length, 0);
          }
          marked.push(artifact);
        } else if (op.operator === "EMC") {assert.ok(marked.length); marked.pop();}
        else if (op.operator === "Tj" && marked.includes(true)) artifactShows++;
      }
      assert.equal(marked.length, 0);
    }
    assert.equal(artifactShows, expected.shadows.length + expected.emptyActualTextGlyphs, "ordinary shadow and retained relief glyphs");
  } finally {await fs.destroy();}
});

for (const failure of ["cancellation", "storage"] as const)
it(`keeps shaped shadow output atomic on ${failure}`, async t => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-shaped-shadow/body-effects-on.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  const used = new Set<PagedStorage>(), closed = new Set<PagedStorage>();
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, close = PagedStorage.prototype.close, append = RetainedPdf.prototype.append;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {used.add(this); assert.ok(size <= 16384); return read.call(this, position, size);});
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {used.add(this); assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);});
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {await close.call(this); closed.add(this);});
  let reached = false;
  t.mock.method(RetainedPdf.prototype, "append", async function(this: RetainedPdf, value: string | Uint8Array) {
    if (typeof value === "string" && value.includes("/Artifact << /ActualText <> >>")) {
      reached = true;
      if (failure === "storage") throw new Error("shadow storage failed");
      controller.abort();
    }
    await append.call(this, value);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(async () => operation, {name: "AbortError"});
    else assert.equal((await operation).exitCode, 1);
    assert.ok(reached);
    for (const storage of used) assert.ok(closed.has(storage));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

// Original tracked-cell inputs retain the ligature-bearing "After" neighbor.
// These incomplete packages are own-renderer regressions; the recorded WASM
// proof uses separate complete packages with identical document/style parts.
for (const sync of [false, true]) for (const [spacing, hashes] of [
  [-20, ["74afd2de7c5d6889f3c09f7a2a09000e3cb4aebafea782022343d3b90f8d7a9d", "886cadce9a99ec7660bea6fc68e888a0623477436625259bd772878203a6af85"]],
  [20, ["d8a3d9a7a6613f7deba0161e3200f5b22d55bcc7b020c729f36623e13156cbe6", "6b7bda456777eab784c0dac863f7cdc61e7c0f1b8b344628ca7ee1b045dd80f1"]]
] as const)
it(`preserves original shaped table tracking ${spacing}, scaling, position and neighbors (sync ${sync})`, async () => {
  const pdfs: PdfDocument[] = [];
  for (const [index, shadow] of ["on", "off"].entries()) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-shaped-shadow/shadow-${spacing}-${shadow}-original.docx`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), hashes[index]);
    const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]), original = input.slice();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
      let stderr = "";
      const result = sync ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
      const pdf = PdfDocument.load(sync ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.deepEqual(textStateErrors(pdf.getPage(0).getRawContentStream()), sync ? [] : [
        {index: spacing === -20 ? 251 : 265, error: "unmatched ET", context: ["q", "g", "G", "w", "re", "B", "Q", "ET"]},
        {error: "unclosed text"}
      ], "preserve the exact existing note-page diagnostic separately from shadow painting");
      for (const {value} of pdf.cos.objects.values()) {
        if (value.kind !== "stream") continue;
        const subtype = dictGet(value.dict, "Subtype");
        if (subtype?.kind === "name" && subtype.decoded === "Form") assert.deepEqual(textStateErrors(pdf.cos.decodeStream(value)), []);
      }
      pdfs.push(pdf);
    } finally {await fs.destroy();}
  }
  const [actual, plain] = pdfs as [PdfDocument, PdfDocument];
  const originalGeometry = (glyph: PdfPlacedGlyph) => ({text: glyph.unicode, matrix: glyph.matrix, size: glyph.fontSize, font: glyph.fontName, color: glyph.color, width: glyph.advanceWidth});
  assert.equal(actual.pageCount, plain.pageCount);
  assert.ok(actual.extractText().includes("Note"));
  const display = actual.getPage(0).evaluateDisplayList(), control = plain.getPage(0).evaluateDisplayList();
  assert.deepEqual(display.glyphs.filter(g => g.actualText !== "").map(originalGeometry), control.glyphs.map(originalGeometry));
  const target = display.glyphs.filter(g => g.actualText !== "" && g.unicode === "H"), shadows = display.glyphs.filter(g => g.actualText === "" && g.unicode !== " ");
  assert.ok(new Set(target.map(g => g.baselineY)).size > 1, "wrapped table text");
  assert.equal(shadows.length, 12, "reset and adjacent text have no shadow");
  for (const [index, shadow] of shadows.entries()) {
    const glyph = target[index]!;
    assert.deepEqual(shadow.color, {r: 0, g: 0, b: 0});
    assert.equal(shadow.fontName, glyph.fontName);
    assert.equal(shadow.fontSize, glyph.fontSize);
    assert.equal(shadow.unicode, glyph.unicode);
    assert.deepEqual(shadow.matrix.slice(0, 4), glyph.matrix.slice(0, 4));
    assert.ok(Math.abs(shadow.matrix[4] - glyph.matrix[4] - 1.1) < 0.001);
    assert.ok(Math.abs(shadow.baselineY - glyph.baselineY + 1.1) < 0.001);
  }
});
