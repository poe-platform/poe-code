import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";

const encode = (text: string) => new TextEncoder().encode(text);
// Recorded actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Values are the final f's X.
// LTR/Hebrew/Latin rows retain their pre-change results as diagnostic controls;
// their independent residuals are not Arabic completed-portion corrections.
const records = [
  {word: "سلام", direction: "rtl", reference: [476.08801, 419.18802, 362.28802, 248.48802]},
  {word: "سلام", direction: "ltr", reference: [157.83801, 214.28802, 270.73801, 383.63803], unchanged: [157.88280, 214.34959, 270.81638, 383.74997]},
  {word: "אבג", direction: "rtl", reference: [480.83801, 428.63803, 376.43802, 272.03802], unchanged: [480.87381, 428.67380, 376.47382, 272.02380]},
  {word: "ONE", direction: "rtl", reference: [504.54205, 504.46808, 504.39410, 504.24615], unchanged: [504.61169, 504.60739, 504.60312, 504.59451]}
] as const;
const repeats = [1, 2, 3, 5];
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];

for (const route of ["command", "sync"] as const) for (const record of records)
test(`completed Arabic portions retain final Latin placement: ${record.word} ${record.direction} (${route})`, async () => {
  const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-arabic-repeat/inputs.zip", import.meta.url))));
  let firstError = 0;
  for (const [i, count] of repeats.entries()) {
    const text = `${record.word} ABC `.repeat(count);
    const script = record.word === "سلام" ? "arabic" : record.word === "אבג" ? "hebrew" : "latin";
    const input = inputs.get(`${script}-${record.direction}-${count}.docx`)!;
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), text + " After");
      const after = glyphs.slice(-5);
      assert.equal(after.map(g => g.unicode).join(""), "After");
      const x = after[1]!.matrix[4], error = x - record.reference[i]!;
      if ("unchanged" in record) assert.ok(Math.abs(x - record.unchanged[i]!) < 0.001, `diagnostic ${count}: ${x}`);
      else {
        if (i === 0) firstError = error;
        assert.ok(Math.abs(error) < 0.05, `${count} repeats: ${x}, reference ${record.reference[i]}`);
        assert.ok(Math.abs(error - firstError) < 0.001, `cumulative drift after ${count} repeats: ${error - firstError}`);
      }
      for (const glyph of glyphs) {
        assert.equal(glyph.fontSize, 12);
        assert.ok(Math.abs(glyph.baselineY - 708.75) < 0.001);
      }
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

const style = {bold: false, italic: false, size: 12, sizeCs: 12, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans"} as const;
test("Arabic completed widths preserve ligatures, raw glyph metrics and partial-line boundaries", () => {
  const text = "سلام ABC سلام ABC  After", length = encode(text).length;
  const styles = [{...style, start: 0, length}];
  const shape = (body: boolean) => docxBidiText(text, styles, false, new AbortController().signal, "rtl", undefined, true, false, body)!;
  const raw = shape(false), body = shape(true);
  const before = raw.line(0, length), after = body.line(0, length);
  assert.equal(after.glyphs.filter(g => g.unicode === "لا").length, 2, "lam-alef remains one shaped glyph");
  assert.deepEqual(after.glyphs.map(({x: _x, ...glyph}) => glyph), before.glyphs.map(({x: _x, ...glyph}) => glyph));
  // The repeated Arabic and Latin portions complete independently in twips:
  // 32.2734375 -> 32.25, 24.673828125 -> 24.65, not round(56.947265625).
  const start = encode("سلام ABC").length, end = encode("سلام ABC سلام ").length;
  assert.equal(body.line(start, end).width, 32.25);
  assert.equal(body.line(encode("سلام ").length, start, 24.65).width, 24.65);
  assert.equal(body.line(start, encode("سلام ABC سلا").length).width, raw.line(start, encode("سلام ABC سلا").length).width, "a split inside Arabic has no completed correction");
  assert.ok(Math.abs(Array.from({length}, (_, i) => body.widthAt(i)).reduce((a, b) => a + b, 0) - after.width) < 1e-10);
  const tail = encode("سلام ABC سلام ").length;
  assert.deepEqual(body.line(tail, length).glyphs, raw.line(tail, length).glyphs, "final Latin portion keeps its existing advances and relative paint");
});

test("a completed Arabic ligature owns a finite boundary width and remains cancellable", () => {
  const text = "لاABCلاABC", length = encode(text).length, controller = new AbortController();
  const styles = [{...style, start: 0, length}];
  const paragraph = docxBidiText(text, styles, false, controller.signal, "rtl", undefined, true, false, true)!;
  const line = paragraph.line(0, length);
  assert.equal(line.glyphs.filter(g => g.unicode === "لا").length, 2);
  assert.ok(Math.abs(Array.from({length}, (_, i) => paragraph.widthAt(i)).reduce((a, b) => a + b, 0) - line.width) < 1e-10);
  assert.throws(() => docxBidiText(text.repeat(6554), styles, false, controller.signal, "rtl", undefined, true, false, true), /paragraph working limit/);
  assert.throws(() => docxBidiText(text, Array.from({length: 65537}, () => styles[0]!), false, controller.signal, "rtl", undefined, true, false, true), /style working limit/);
  controller.abort();
  assert.throws(() => paragraph.line(0, length), {name: "AbortError"});
  assert.throws(() => docxBidiText(text, styles, false, controller.signal, "rtl", undefined, true, false, true), {name: "AbortError"});
});

for (const properties of [
  {characterSpacing: 1}, {horizontalScale: 80}, {rotation: true}, {combine: true}, {autoKerning: true},
  {border: {color: "000000", width: 1, space: 1}}, {smallCaps: true}, {verticalAlign: "superscript"}, {italicCs: true}
] as const)
test(`Arabic width completion retains unqualified formatting: ${JSON.stringify(properties)}`, () => {
  const text = "سلام ABC سلام ABC  After", length = encode(text).length;
  const styles = [{...style, ...properties, start: 0, length}];
  const shape = (body: boolean) => docxBidiText(text, styles, false, new AbortController().signal, "rtl", undefined, true, false, body)!;
  const raw = shape(false), body = shape(true);
  assert.deepEqual({...body.line(0, length), anchor: undefined}, {...raw.line(0, length), anchor: undefined});
  for (let i = 0; i < length; i++) assert.equal(body.widthAt(i), raw.widthAt(i));
});

for (const text of ["سَلَام ABC سَلَام ABC After", "سلام\tABC سلام ABC After", "سلام ABC אבג After"])
test(`Arabic completion leaves marks, tabs and mixed CTL boundaries intact: ${text}`, () => {
  const length = encode(text).length, styles = [{...style, start: 0, length}];
  const shape = (body: boolean) => docxBidiText(text, styles, false, new AbortController().signal, "rtl", undefined, true, false, body)!;
  const raw = shape(false), body = shape(true);
  assert.deepEqual({...body.line(0, length), anchor: undefined}, {...raw.line(0, length), anchor: undefined});
  for (let i = 0; i < length; i++) assert.equal(body.widthAt(i), raw.widthAt(i));
});

for (const failure of ["output limit", "cancel publication"] as const)
test(`Arabic repeat output remains atomic: ${failure}`, async () => {
  const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-arabic-repeat/inputs.zip", import.meta.url))));
  const input = inputs.get("arabic-rtl-5.docx")!;
  const fs = createMemoryFuseFileSystem(), saved = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const publish = fs.publish!.bind(fs);
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384, "bounded publication chunks");
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === stopped);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  } finally {await fs.destroy();}
});
