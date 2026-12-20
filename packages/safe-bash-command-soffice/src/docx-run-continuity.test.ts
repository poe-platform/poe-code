import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import records from "./fixtures/docx-run-continuity/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
// Document XML is unchanged; retain defaults/Normal and omit unused package styles.
const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/docx-run-continuity/inputs.zip", import.meta.url))));
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
// Actual LibreOffice WASM 24.8.8.0.0, converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: each split/merged pair has identical
// full glyph records and pixels at 144/288/720 DPI. Arabic merged controls retain
// independent paint residuals; their recorded own geometry must stay unchanged.
for (const route of ["command", "sync"] as const) for (const record of records)
test(`equivalent Word runs retain continuous Western paint: ${record.name} (${route})`, async () => {
  const outputs = [];
  for (const boundary of ["merged", "split"]) {
    const input = inputs.get(`${record.name}-${boundary}.docx`)!;
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(page.width, 612); assert.equal(page.height, 792);
      outputs.push(glyphs);
      if (boundary === "merged") {
        assert.equal(glyphs.map(g => g.unicode).join(""), record.own.map(g => g.text).join(""));
        for (const [i, glyph] of glyphs.entries()) {
          const expected = record.own[i]!;
          assert.equal(glyph.fontSize, expected.size);
          assert.ok(Math.abs(glyph.advanceWidth - expected.advance) < 0.000001);
          assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.0001, `merged glyph ${i} X`);
          assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.0001, `merged glyph ${i} Y`);
        }
      }
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => new TextDecoder().decode(entry.name)), ["input.pdf"]);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(outputs[1], outputs[0], "source run storage cannot change glyph paint or metrics");
  // Compare recorded Western paint only. Arabic glyph origins are independent.
  const western = outputs[1]!.slice(-5);
  assert.equal(western.map(g => g.unicode).join(""), record.western.slice(-5).map(g => g.text).join(""));
  for (const [i, glyph] of western.entries()) assert.ok(Math.abs(glyph.matrix[4] - record.western.slice(-5)[i]!.origin[0]!) < (record.name === "arabic-ltr-1" ? 0.01 : 0.0001));
});

const style = {bold: false, italic: false, size: 12, sizeCs: 12, fontFamily: "Arial", fontFamilyCs: "DejaVu Sans"} as const;
const text = "ONE ABC  After", length = encode(text).length;
const styles = [{...style, start: 0, length: 8}, {...style, start: 8, length: length - 8}];
test("continuous body paint keeps source ownership, fitting and partial lines", () => {
  const signal = new AbortController().signal;
  const split = docxBidiText(text, styles, false, signal, "rtl", undefined, true, false, true)!;
  const merged = docxBidiText(text, [{...style, start: 0, length}], false, signal, "rtl", undefined, true, false, true)!;
  const raw = docxBidiText(text, styles, false, signal, "rtl")!;
  const geometry = (line: ReturnType<typeof split.line>) => line.glyphs.map(({style: _style, ...glyph}) => glyph);
  assert.deepEqual(geometry(split.line(0, length)), geometry(merged.line(0, length)));
  assert.notDeepEqual(geometry(split.line(0, length)), geometry(raw.line(0, length)), "shared hosts keep their original portions");
  for (const glyph of split.line(0, length).glyphs) assert.equal(glyph.style, styles[glyph.index < 8 ? 0 : 1]);
  for (let i = 0; i < length; i++) {
    assert.equal(split.fontAt(i)!.style, styles[i < 8 ? 0 : 1]);
    assert.equal(split.widthAt(i), merged.widthAt(i));
    assert.equal(split.widthAt(i), raw.widthAt(i));
  }
  assert.equal(split.line(0, length).width, raw.line(0, length).width);
  assert.deepEqual(geometry(split.line(4, 11)), geometry(merged.line(4, 11)));
});

for (const change of [{color: "FF0000"}, {bold: true}, {size: 14}, {characterSpacing: 10},
  {documentField: {id: 1, name: "user-defined", fixed: true, property: "name", dataStyle: "N0"}},
  {footnoteReference: true}, {rotation: true}, {uri: {position: 0, size: 1}}] as const)
test(`continuous body paint retains a real property boundary: ${JSON.stringify(change)}`, () => {
  const runs = [styles[0]!, {...styles[1]!, ...change}], signal = new AbortController().signal;
  const body = docxBidiText(text, runs, false, signal, "rtl", undefined, true, false, true)!;
  const raw = docxBidiText(text, runs, false, signal, "rtl")!;
  assert.deepEqual(body.line(0, length).glyphs, raw.line(0, length).glyphs);
});

for (const properties of [{rotation: true}, {combine: true}, {autoKerning: true}, {horizontalScale: 80},
  {characterSpacing: 10}, {smallCaps: true}, {verticalAlign: "superscript"},
  {documentField: {id: 1, name: "user-defined", fixed: true, property: "name", dataStyle: "N0"}}] as const)
test(`unqualified equal runs keep separate shaping: ${JSON.stringify(properties)}`, () => {
  const runs = styles.map(run => ({...run, ...properties})), signal = new AbortController().signal;
  assert.deepEqual(docxBidiText(text, runs, false, signal, "rtl", undefined, true, false, true)!.line(0, length).glyphs,
    docxBidiText(text, runs, false, signal, "rtl")!.line(0, length).glyphs);
});

for (const value of ["ONE AB\tC  After", "ONE ABq̇  After", "ONE ABé  After", "سلام ABC سلام ABC  After"])
test(`continuous body paint preserves tabs, marks and Arabic ligatures: ${value}`, () => {
  const length = encode(value).length, boundary = encode(value.slice(0, 8)).length;
  const runs = [{...style, start: 0, length: boundary}, {...style, start: boundary, length: length - boundary}];
  const signal = new AbortController().signal;
  const body = docxBidiText(value, runs, false, signal, "rtl", undefined, true, false, true)!;
  const whole = docxBidiText(value, [{...style, start: 0, length}], false, signal, "rtl", undefined, true, false, true)!;
  if (value.startsWith("سلام")) {
    assert.equal(body.line(0, length).glyphs.filter(g => g.unicode === "لا").length, 2);
    assert.equal(body.line(0, length).width, whole.line(0, length).width);
  } else {
    const raw = docxBidiText(value, runs, false, signal, "rtl")!;
    const tabs = value.includes("\t") ? new Map([[6, 100]]) : undefined;
    assert.deepEqual(body.line(0, length, 200, tabs).glyphs, raw.line(0, length, 200, tabs).glyphs);
    for (let i = 0; i < length; i++) assert.equal(body.widthAt(i), raw.widthAt(i));
  }
});

test("continuous paint preserves inline object ownership and width", () => {
  const text = "ONE ABC\ufffc  After", length = encode(text).length, signal = new AbortController().signal;
  const image = {width: 30, height: 20}, object = {...style, start: 7, length: 3, image};
  const runs = [{...style, start: 0, length: 7}, object, {...style, start: 10, length: length - 10}];
  const body = docxBidiText(text, runs, false, signal, "rtl", undefined, true, false, true)!;
  const raw = docxBidiText(text, runs, false, signal, "rtl")!;
  assert.deepEqual({...body.line(0, length), anchor: undefined}, {...raw.line(0, length), anchor: undefined});
  assert.equal(body.widthAt(7), 30);
  assert.equal(body.fontAt(7)!.style, object);
});

test("continuous paint retains paragraph bounds and cancellation during layout", () => {
  const controller = new AbortController();
  const paragraph = docxBidiText(text, styles, false, controller.signal, "rtl", undefined, true, false, true)!;
  assert.throws(() => docxBidiText(text.repeat(5000), styles, false, controller.signal, "rtl", undefined, true, false, true), /paragraph working limit/);
  assert.throws(() => docxBidiText(text, Array.from({length: 65537}, () => styles[0]!), false, controller.signal, "rtl", undefined, true, false, true), /style working limit/);
  controller.abort();
  assert.throws(() => paragraph.line(0, length), {name: "AbortError"});
  assert.throws(() => docxBidiText(text, styles, false, controller.signal, "rtl", undefined, true, false, true), {name: "AbortError"});
});
