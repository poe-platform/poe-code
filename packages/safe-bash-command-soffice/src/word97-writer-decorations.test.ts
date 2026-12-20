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
const context = {signal, limits: defaultSsconvertLimits, environment: {env: {}, locale: "C", timezone: "UTC"}, own() {}};
const encode = (text: string) => new TextEncoder().encode(text);
function input(decoration?: "underline" | "strike" | "color") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr>${decoration === "underline" ? "<w:u w:val=\"single\"/>" : decoration === "strike" ? "<w:strike/>" : decoration === "color" ? '<w:color w:val="C00000"/>' : ""}</w:rPr><w:t>Target</w:t></w:r><w:r><w:rPr><w:u w:val="none"/><w:strike w:val="false"/></w:rPr><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)});
}

function characterStyle(bytes: Uint8Array) {
  const style: {bold: boolean; italic: boolean; strike: boolean; underline: boolean; color?: string} = {bold: false, italic: false, strike: false, underline: false};
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const size = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(size > 0 && at + 2 + size <= bytes.length);
    if (code === 0x0835) style.bold = bytes[at + 2] === 1;
    if (code === 0x0836) style.italic = bytes[at + 2] === 1;
    if (code === 0x0837) style.strike = bytes[at + 2] === 1;
    if (code === 0x2a3e) style.underline = bytes[at + 2] === 1;
    if (code === 0x6870) style.color = Buffer.from(bytes.subarray(at + 2, at + 5)).toString("hex").toUpperCase();
    at += 2 + size;
  }
  return style;
}

// Inspect MS-DOC PlcBteChpx/ChpxFkp directly, without the Soffice DOC importer.
function characters(doc: Uint8Array) {
  assert.deepEqual([...doc.subarray(0, 8)], [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const streams = readCfb(doc, context), word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const offset = fib.getUint32(250, true), count = (fib.getUint32(254, true) - 4) / 8;
  const result: {text: string; bold: boolean; italic: boolean; strike: boolean; underline: boolean}[] = [];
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
      result.push({text: new TextDecoder("utf-16le").decode(word.subarray(previous, next)), ...characterStyle(property ? fkp.subarray(property + 1, property + 1 + fkp[property]!) : new Uint8Array())});
      previous = next;
    }
    assert.equal(index.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, end);
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOC, reopened by the same
// independent converter as DOCX: only Target has w:u. WordDocument offsets and
// complete CHPX bytes from its original DOC (Unicode body starts at 2048):
// 2048..2062 434a18004f4a0500514a0500
// 2062..2074 434a18003e2a014f4a0500514a0500
// 2074..2086 434a18004f4a0500514a0500
// CKul = 0x2a3e, operand 1; an empty CHPX restores the default unadorned style.
const expected = [{bold: false, italic: false, text: "Before ", strike: false, underline: false}, {bold: false, italic: false, text: "Target", strike: false, underline: true}, {bold: false, italic: false, text: " After\r", strike: false, underline: false}];

it("writes the recorded Word97 underline semantics and keeps the plain control byte-identical", () => {
  const block = {kind: "paragraph" as const, text: "Before Target After"};
  const plain = writeWord97([block], signal);
  assert.equal(createHash("sha256").update(plain).digest("hex"), "763efa397328a0c10e37eef21836fbbf034fc1fa8b6c6744e511853759e72120");
  const formatted = writeWord97([{...block, styles: [{start: 7, end: 13, bold: false, italic: false, underline: 1}]}], signal);
  assert.deepEqual(characters(formatted), expected);
  const reference = ["434a18004f4a0500514a0500", "434a18003e2a014f4a0500514a0500", "434a18004f4a0500514a0500"];
  assert.deepEqual(reference.map(bytes => characterStyle(Buffer.from(bytes, "hex"))), expected.map(({text: _text, ...style}) => style));
  const files = new Map([["/plain.docx", input()]]);
  assert.equal(runSofficeCliSync(["--convert-to", "doc", "/plain.docx"], files).exitCode, 0);
  assert.deepEqual(files.get("/plain.doc"), plain);
});

it("keeps UTF-16 run offsets after CRLF normalization and resets paragraph marks", () => {
  const output = writeWord97([{kind: "paragraph", text: "😀\r\nTarget\n後", styles: [
    {start: 4, end: 10, bold: false, italic: false, underline: 1}, {start: 10, end: 12, bold: false, italic: false, underline: 0}
  ]}, {kind: "paragraph", text: "終", styles: [{start: 0, end: 1, bold: false, italic: false, underline: 1}]}], signal);
  assert.deepEqual(characters(output), [
    {bold: false, italic: false, text: "😀\v", strike: false, underline: false}, {bold: false, italic: false, text: "Target", strike: false, underline: true}, {bold: false, italic: false, text: "\v後\r", strike: false, underline: false},
    {bold: false, italic: false, text: "終", strike: false, underline: true}, {bold: false, italic: false, text: "\r", strike: false, underline: false}
  ]);
});

it("covers multiple formatting pages without losing alternating runs", () => {
  const styles = Array.from({length: 3100}, (_, start) => ({start, end: start + 1, bold: false, italic: false, underline: start % 2 === 0 ? 1 : 0}));
  const runs = characters(writeWord97([{kind: "paragraph", text: "x".repeat(styles.length), styles}], signal));
  assert.equal(runs.length, styles.length);
  for (const [index, run] of runs.entries()) assert.deepEqual(run, {bold: false, italic: false, text: index === styles.length - 1 ? "x\r" : "x", strike: false, underline: index % 2 === 0});
});

for (const decoration of ["underline", "strike", "color"] as const) for (const route of ["sync", "async", "file", "command"] as const) it(`preserves ${decoration} through DOCX to DOC (${route})`, async () => {
  const source = input(decoration), original = source.slice(), args = ["--headless", "--convert-to", "doc", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", source]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr); assert.ok(result.stdout.includes("MS Word 97"));
    assert.deepEqual(files.get("/input.docx"), original); output = files.get("/input.doc")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", source);
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0); output = await readFuseFile(fs, "/input.doc");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await fs.destroy();}
  }
  assert.deepEqual(characters(output), decoration === "color" ? colorExpected : decoration === "strike" ? strikeExpected : expected);
  assert.deepEqual(output, writeWord97([{kind: "paragraph", text: "Before Target After", styles: [{start: 7, end: 13, bold: false, italic: false, underline: decoration === "underline" ? 1 : 0, strike: decoration === "strike", color: decoration === "color" ? "C00000" : undefined}]}], signal));
});

for (const mode of ["budget", "cancel"] as const) it(`keeps the destination intact on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input("color"), keep = encode("KEEP");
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

it("preserves every bold/italic/underline/strike combination across full formatting pages", () => {
  const styles = Array.from({length: 3100}, (_, start) => ({
    start, end: start + 1, bold: (start & 1) !== 0, italic: (start & 2) !== 0, underline: (start & 4) !== 0 ? 1 : 0, strike: (start & 8) !== 0
  }));
  const output = writeWord97([{kind: "paragraph", text: "x".repeat(styles.length), styles}], signal);
  assert.deepEqual(characters(output), [
    ...styles.map(style => ({text: "x", bold: style.bold, italic: style.italic, strike: style.strike, underline: style.underline === 1})),
    {text: "\r", bold: false, italic: false, strike: false, underline: false}
  ]);
});

// Recorded LibreOffice WASM strike DOC, independently reopened as DOCX with
// w:strike only on Target. sprmCFStrike (0x0837) has operand 1.
const strikeExpected = expected.map(run => ({...run, underline: false, strike: run.text === "Target"}));
it("writes the recorded Word97 single-strike semantics on the original run", () => {
  const output = writeWord97([{kind: "paragraph", text: "Before Target After", styles: [
    {start: 7, end: 13, bold: false, italic: false, strike: true},
    {start: 13, end: 19, bold: false, italic: false, strike: false}
  ]}], signal);
  assert.deepEqual(characters(output), strikeExpected);
  const reference = ["434a18004f4a0500514a0500", "370801434a18004f4a0500514a0500", "434a18004f4a0500514a0500"];
  assert.deepEqual(reference.map(bytes => characterStyle(Buffer.from(bytes, "hex"))), strikeExpected.map(({text: _text, ...style}) => style));
});

it("resets strike after normalized line breaks and between paragraphs", () => {
  const output = writeWord97([{kind: "paragraph", text: "😀\r\nTarget\n後", styles: [
    {start: 4, end: 10, bold: false, italic: false, strike: true}
  ]}, {kind: "paragraph", text: "終", styles: [{start: 0, end: 1, bold: false, italic: false, strike: true}]}], signal);
  assert.deepEqual(characters(output), [
    {bold: false, italic: false, text: "😀\v", strike: false, underline: false},
    {bold: false, italic: false, text: "Target", strike: true, underline: false},
    {bold: false, italic: false, text: "\v後\r", strike: false, underline: false},
    {bold: false, italic: false, text: "終", strike: true, underline: false},
    {bold: false, italic: false, text: "\r", strike: false, underline: false}
  ]);
});

// Recorded LibreOffice WASM color DOC, independently reopened as DOCX with
// w:color="C00000" only on Target. CIco (0x2a42) is a palette fallback;
// CCv (0x6870) stores the precise R/G/B bytes followed by the automatic flag.
const colorExpected = expected.map(run => ({...run, underline: false, ...(run.text === "Target" ? {color: "C00000"} : {})}));
it("writes recorded Word97 RGB semantics and resets adjacent plain runs", () => {
  const output = writeWord97([{kind: "paragraph", text: "Before Target After", styles: [
    {start: 7, end: 13, bold: false, italic: false, color: "C00000"}
  ]}], signal);
  assert.deepEqual(characters(output), colorExpected);
  const reference = ["434a18004f4a0500514a0500", "422a067068c0000000434a18004f4a0500514a0500", "434a18004f4a0500514a0500"];
  assert.deepEqual(reference.map(bytes => characterStyle(Buffer.from(bytes, "hex"))), colorExpected.map(({text: _text, ...style}) => style));
});

it("packs distinct RGB colors with every implemented character property across pages", () => {
  const styles = Array.from({length: 3100}, (_, start) => ({
    start, end: start + 1, color: (start * 3137).toString(16).padStart(6, "0").toUpperCase(),
    bold: (start & 1) !== 0, italic: (start & 2) !== 0, underline: (start & 4) !== 0 ? 1 : 0, strike: (start & 8) !== 0
  }));
  assert.deepEqual(characters(writeWord97([{kind: "paragraph", text: "x".repeat(styles.length), styles}], signal)), [
    ...styles.map(style => ({text: "x", color: style.color, bold: style.bold, italic: style.italic, strike: style.strike, underline: style.underline === 1})),
    {text: "\r", bold: false, italic: false, strike: false, underline: false}
  ]);
});

it("keeps color offsets after CRLF and surrogate pairs and clears paragraph marks", () => {
  const output = writeWord97([{kind: "paragraph", text: "😀\r\nTarget\n後", styles: [
    {start: 4, end: 10, bold: false, italic: false, color: "123456"},
    {start: 10, end: 12, bold: false, italic: false, color: "000000"}
  ]}, {kind: "paragraph", text: "終", styles: [{start: 0, end: 1, bold: false, italic: false, color: "C00000"}]}], signal);
  const plain = {bold: false, italic: false, strike: false, underline: false};
  assert.deepEqual(characters(output), [
    {...plain, text: "😀\v"}, {...plain, text: "Target", color: "123456"}, {...plain, text: "\v後", color: "000000"},
    {...plain, text: "\r"}, {...plain, text: "終", color: "C00000"}, {...plain, text: "\r"}
  ]);
});
