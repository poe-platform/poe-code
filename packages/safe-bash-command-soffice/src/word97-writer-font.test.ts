import assert from "node:assert/strict";
import {it} from "node:test";
import {createHash} from "node:crypto";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
function input(font = "Courier New") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}"/></w:rPr><w:t>Target</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)});
}

function fontIndexes(bytes: Uint8Array) {
  let ascii = 0, high = 0;
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0x4a4f) ascii = bytes[at + 2]! | bytes[at + 3]! << 8;
    if (code === 0x4a51) high = bytes[at + 2]! | bytes[at + 3]! << 8;
    at += 2 + length;
  }
  assert.equal(ascii, high, "ASCII and high ANSI font slots agree");
  return ascii;
}

// Inspect MS-DOC PlcBteChpx/ChpxFkp directly, without the Soffice DOC importer.
function characters(doc: Uint8Array) {
  assert.deepEqual([...doc.subarray(0, 8)], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const offset = fib.getUint32(250, true), count = (fib.getUint32(254, true) - 4) / 8;
  const fontOffset = fib.getUint32(274, true), fontLength = fib.getUint32(278, true);
  const fonts: string[] = [];
  if (fontLength) {
    assert.equal(index.getUint16(fontOffset + 2, true), 0);
    let at = fontOffset + 4;
    for (let i = 0; i < index.getUint16(fontOffset, true); i++) {
      const length = table[at]! + 1;
      assert.ok(length >= 42 && at + length <= fontOffset + fontLength);
      assert.equal(index.getUint16(at + length - 2, true), 0);
      fonts.push(new TextDecoder("utf-16le").decode(table.subarray(at + 40, at + length - 2)));
      at += length;
    }
    assert.equal(at, fontOffset + fontLength);
  } else fonts.push("Times New Roman");
  const result: {text: string; font: string}[] = [];
  let previous = start;
  for (let page = 0; page < count; page++) {
    assert.equal(index.getUint32(offset + page * 4, true), previous);
    const position = index.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = word.subarray(position, position + 512), view = new DataView(fkp.buffer, fkp.byteOffset);
    const runs = fkp[511]!;
    for (let run = 0; run < runs; run++) {
      assert.equal(view.getUint32(run * 4, true), previous);
      const next = view.getUint32(run * 4 + 4, true), property = fkp[(runs + 1) * 4 + run]! * 2;
      assert.ok(next > previous && next <= end);
      if (property) {
        assert.ok(property >= (runs + 1) * 4 + runs);
        assert.ok(property + 1 + fkp[property]! <= 511);
      }
      result.push({text: new TextDecoder("utf-16le").decode(word.subarray(previous, next)), font: fonts[fontIndexes(property ? fkp.subarray(property + 1, property + 1 + fkp[property]!) : new Uint8Array())]!});
      previous = next;
    }
    assert.equal(index.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, end);
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOC character records:
// 2048..2062 Before : 434a18004f4a0500514a0500
// 2062..2074 Target : 434a18004f4a0600514a0600
// 2074..2086  After : 434a18004f4a0500514a0500
// SttbfFfn indexes 5/6 name Times New Roman/Courier New. Independently reopened
// DOCX has these w:rFonts ascii/hAnsi values on the same three runs.
const reference = ["434a18004f4a0500514a0500", "434a18004f4a0600514a0600", "434a18004f4a0500514a0500"];
const expected = [{text: "Before ", font: "Times New Roman"}, {text: "Target", font: "Courier New"}, {text: " After\r", font: "Times New Roman"}];
it("writes recorded Word97 font semantics and resets adjacent plain runs", () => {
  assert.deepEqual(reference.map(bytes => fontIndexes(Buffer.from(bytes, "hex"))), [5, 6, 5]);
  const output = writeWord97([{kind: "paragraph", text: "Before Target After", styles: [
    {start: 7, end: 13, bold: false, italic: false, fontFamily: "Courier"},
    {start: 13, end: 19, bold: false, italic: false, fontFamily: "Times New Roman"}
  ]}], signal);
  assert.deepEqual(characters(output), expected);
});

it("keeps the plain control byte-identical with explicit default fonts", () => {
  const files = new Map([["/plain.docx", input("Times New Roman")]]);
  assert.equal(runSofficeCliSync(["--convert-to", "doc", "/plain.docx"], files).exitCode, 0);
  const output = files.get("/plain.doc")!;
  assert.equal(createHash("sha256").update(output).digest("hex"), "763efa397328a0c10e37eef21836fbbf034fc1fa8b6c6744e511853759e72120");
  assert.deepEqual(characters(output), [{text: "Before Target After\r", font: "Times New Roman"}]);
});

it("keeps UTF-16 font boundaries through line and paragraph breaks", () => {
  const output = writeWord97([{kind: "paragraph", text: "😀\r\nTarget\n後", styles: [
    {start: 4, end: 10, bold: false, italic: false, fontFamily: "Courier"}
  ]}, {kind: "paragraph", text: "終", styles: [{start: 0, end: 1, bold: false, italic: false, fontFamily: "Arial"}]}], signal);
  assert.deepEqual(characters(output), [
    {text: "😀\v", font: "Times New Roman"}, {text: "Target", font: "Courier New"}, {text: "\v後\r", font: "Times New Roman"},
    {text: "終", font: "Arial"}, {text: "\r", font: "Times New Roman"}
  ]);
});

it("packs different fonts with existing properties across formatting pages", () => {
  const families = ["Courier", "Arial", "DejaVu Sans", "Times New Roman"] as const;
  const styles = Array.from({length: 320}, (_, start) => ({
    start, end: start + 1, fontFamily: families[start % families.length]!, size: (start + 25) / 2,
    bold: (start & 1) !== 0, italic: (start & 2) !== 0,
    underline: (start & 4) !== 0 ? 1 : 0, strike: (start & 8) !== 0, color: "123456"
  }));
  const output = writeWord97([{kind: "paragraph", text: "x".repeat(styles.length), styles}], signal);
  assert.deepEqual(characters(output), [...styles.map(style => ({text: "x", font: style.fontFamily === "Courier" ? "Courier New" : style.fontFamily})), {text: "\r", font: "Times New Roman"}]);
});

it("keeps DOCX command/file and async/sync exports identical and sources unchanged", async () => {
  const source = input(), original = source.slice(), args = ["--headless", "--convert-to", "doc", "/input.docx"];
  const files = new Map([["/input.docx", source]]);
  const sync = runSofficeCliSync(args, files);
  assert.equal(sync.exitCode, 0, sync.stderr);
  assert.ok(sync.stdout.includes("MS Word 97"));
  const expectedBytes = files.get("/input.doc")!;
  assert.deepEqual(characters(expectedBytes), expected);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), expectedBytes);
  assert.deepEqual(files.get("/input.docx"), original);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expectedBytes);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expectedBytes);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel"] as const) it(`keeps font DOC export atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input(), keep = encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    if (mode === "cancel") controller.abort();
    await assert.rejects(runSofficeFileCli(["--convert-to", "doc", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
  } finally {await fs.destroy();}
});

it("keeps direct text extraction independent of the document font", () => {
  const source = input("Custom font"), files = new Map([["/input.docx", source]]);
  const result = runSofficeCliSync(["--cat", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(result.stdout.includes("Before Target After"));
  assert.deepEqual(files.get("/input.docx"), source);
});
