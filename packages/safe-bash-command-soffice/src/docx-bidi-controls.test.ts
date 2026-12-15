import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import {docxDocumentPrefix, docxDocumentSuffix, docxMetadata} from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
function document(runs: string[], rtl = false, padding = false) {
  return createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr>${rtl ? "<w:bidi/>" : ""}</w:pPr>${runs.map((text, index) => `<w:r>${index % 2 ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p>${docxDocumentSuffix}`),
    ...(padding ? {"padding.bin": new Uint8Array(9 * 1024 * 1024)} : {})
  });
}

// Paint order and source ownership are independent. Project the serialized
// glyph mappings through the shaper's source indices, retaining the logical
// text assertion even when a body Arabic run paints in visual order.
function logicalDisplayText(pdf: PdfDocument, runs: readonly string[], rtl = false) {
  let start = 0;
  const styles = runs.map((text, index) => {
    // The DOCX omits w:kern, so its runs use the default enabled kerning.
    const length = encode(text).length, style = {start, length, bold: index % 2 === 1, italic: false, autoKerning: true};
    start += length;
    return style;
  });
  const shaped = docxBidiText(runs.join(""), styles, false, new AbortController().signal, rtl ? "rtl" : "ltr");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  if (!shaped) return glyphs.map(glyph => glyph.unicode).join("");
  const source = shaped.line(0, start).glyphs;
  const painted = [...source].sort((a, b) => (a.paintIndex ?? a.index) - (b.paintIndex ?? b.index));
  assert.equal(glyphs.length, painted.length);
  return glyphs.map((glyph, index) => ({text: glyph.unicode, index: painted[index]!.index}))
    .sort((a, b) => a.index - b.index).map(glyph => glyph.text).join("");
}

// Recorded LibreOffice WASM 2.7.2 (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0)
// omits these controls from the ordinary glyph mappings. This tests that local
// contract, not override-layout parity: Latin LTR LRI/FSI retain their initial
// control in the reference ToUnicode; Arabic/Hebrew RLO group numbers differently.
// Punctuation, wrapped lines and Arabic mark extraction have separate boundaries.
const controls = ["\u200e", "\u200f", "\u061c", "\u202a", "\u202b", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068"];
for (const route of ["command", "sync"] as const) test(`omitted bidi controls do not become glyph ActualText (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const rtl of [false, true]) for (const plain of ["ABC 123 XYZ", "مرحبا 123 بالعالم", "שלום 123 עולם"]) {
      for (const control of ["", ...controls]) {
        const text = !control ? plain : controls.indexOf(control) < 3 ? plain.replace(" ", `${control} `)
          : `${control}${plain}${controls.indexOf(control) < 7 ? "\u202c" : "\u2069"}`;
        const input = document([text], rtl), original = input.slice(), files = new Map([["/input.docx", input]]);
        await writeFuseFile(fs, "/input.docx", input);
        let stderr = "";
        const result = route === "sync" ? runSofficeCliSync(args, files)
          : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
            ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
            stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
        assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
        const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
        const extracted = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))).join("\n");
        assert.equal(logicalDisplayText(pdf, [text], rtl), plain, JSON.stringify({route, rtl, text}));
        assert.equal(extracted, pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join(""),
          "raw extraction follows painting without reintroducing omitted controls");
        assert.ok(pdf.getPage(0).evaluateDisplayList().glyphs.every(glyph => glyph.actualText === undefined), "ordinary glyphs need no replacement wrapper");
        assert.deepEqual(input, original);
        assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      }
    }
  } finally {await fs.destroy();}
});

for (const [runs, expected] of [
  [["مرحبا\u200f بالعالم"], "مرحبا بالعالم"],
  [["Start \u2067مرحبا 123\u2069 end."], "Start مرحبا 123 end."],
  [["Start ", "\u2067", "مرحبا", "\u2069", " end."], "Start مرحبا end."],
  [["\u200f\u202b\u202c\u2067\u2069"], "\u200f\u202b\u202c\u2067\u2069"]
] as const) test(`buffered bidi glyph mappings preserve adjacent source runs: ${JSON.stringify(runs)}`, async () => {
  const input = document([...runs]), original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  if (expected === runs.join(""))
    assert.equal(pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))).join("\n"), expected);
  else assert.equal(logicalDisplayText(pdf, runs), expected);
  // Controls-only lines retain their existing invisible fallback mapping.
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  if (expected === runs.join("")) assert.equal(glyphs.map(glyph => glyph.unicode).join("").trim(), "");
  else assert.ok(glyphs.every(glyph => glyph.actualText === undefined));
  assert.deepEqual(files.get("/input.docx"), original);
});

for (const failure of ["none", "output limit", "storage failure", "cancel storage", "cancel publication"] as const)
test(`bidi controls and clusters preserve bounded storage and atomic output: ${failure}`, async () => {
  const input = document(["Start \u2067", "مرحبا", " بَ لَا بَّ\u2069 end."], false, true);
  const fs = createMemoryFuseFileSystem(), saved = encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
  fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
  fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args);};
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded backing writes");
      if (failure === "storage failure") throw stopped;
      if (failure === "cancel storage") controller.abort(stopped);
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
  const run = async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  try {
    if (failure === "none") {
      assert.equal((await run()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(run, failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0); assert.equal(closed, created); assert.equal(scratch.size, 0);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

test("buffered control conversion cancellation preserves source and output", async () => {
  const input = document(["بَ\u200f لَا بَّ"]), original = input.slice(), saved = encode("previous PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const controller = new AbortController(), stopped = new Error("cancel bidi controls");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(stopped);
  await assert.rejects(conversion, error => error === stopped);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", saved]]));
});
