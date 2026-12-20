import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createStoredZipArchive, createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal, encode = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
function document(feature = "table") {
  const cell = (text: string) => `<w:tc><w:tcPr><w:tcW w:w="2880" w:type="dxa"/>${feature === "merged" ? '<w:vMerge w:val="restart"/>' : feature === "shaded" ? '<w:shd w:fill="FF0000"/>' : ""}</w:tcPr>${feature === "nested" ? `<w:tbl><w:tr><w:tc>${paragraph(text)}</w:tc></w:tr></w:tbl>` : paragraph(text)}</w:tc>`;
  const table = `<w:tbl><w:tblPr><w:tblW w:w="5760" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="2880"/></w:tblGrid><w:tr>${cell("A1")}${cell("A2")}</w:tr><w:tr>${cell("B1")}${cell("B2")}</w:tr></w:tbl>`;
  return createStoredZipArchive({"word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Before")}${feature === "plain" ? "" : table}${paragraph("After")}</w:body></w:document>`)});
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PAPX records. Its independent
// DOCX reread has [[A1,A2],[B1,B2]], with a Before/After paragraph outside the table.
// The oracle rounds the second column down one twip; the authored grid is 2880/2880.
const plain = "000003240061240013a4000014a4000041240000";
const cell = "000016240149660100000003240061240013a4000014a40000412400";
const row = "000016240117240149660100000008d63000020000400b7f160000000000000000000000000000000000000000000000000000000000000000000000000000000009d6040000000012d614000000ff000000ff0000000000ff000000ff000070d614000000ff000000ff0000000000ff000000ff000070d614000000ff000000ff0000000000ff000000ff000034d60600010103000034d606000102036c0034d60600010403000034d606000108036c0066340003340000";
function semantics(text: string, bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(0, true), 0, "Normal style");
  let inTable = false, rowEnd = false, depth = 0;
  const edges: number[] = [];
  for (let at = 2; at + 1 < bytes.length;) {
    const code = view.getUint16(at, true);
    if (code === 0) {assert.equal(at + 2, bytes.length); break;}
    let length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!, start = at + 2;
    if (code === 0xd608) {length = view.getUint16(start, true) - 1; start += 2;}
    else if (length === 0) {length = bytes[start]!; start++;}
    assert.ok(start + length <= bytes.length);
    if (code === 0x2416) inTable = bytes[start] === 1;
    if (code === 0x2417) rowEnd = bytes[start] === 1;
    if (code === 0x6649) depth = view.getUint32(start, true);
    if (code === 0xd608) {
      const cells = bytes[start]!;
      assert.equal(length, 1 + (cells + 1) * 2 + cells * 20);
      for (let index = 0; index <= cells; index++) edges.push(view.getInt16(start + 1 + index * 2, true));
      assert.ok(bytes.subarray(start + 1 + (cells + 1) * 2, start + length).every(value => value === 0), "unmerged cells without borders");
    }
    at = start + length;
  }
  return {text, inTable, rowEnd, depth, edges};
}
function paragraphs(bytes: Uint8Array) {
  assert.deepEqual([...bytes.subarray(0, 8)], [208, 207, 17, 224, 161, 177, 26, 225]);
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength), bte = new DataView(table.buffer, table.byteOffset, table.byteLength);
  assert.equal(fib.getUint16(0, true), 0xa5ec); assert.equal(fib.getUint16(2, true), 0xc1);
  const offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const output: ReturnType<typeof semantics>[] = [];
  let next = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(bte.getUint32(offset + page * 4, true), next);
    const base = bte.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const runs = word[base + 511]!;
    for (let run = 0; run < runs; run++) {
      assert.equal(fib.getUint32(base + run * 4, true), next);
      const end = fib.getUint32(base + (run + 1) * 4, true);
      let pointer = word[base + (runs + 1) * 4 + run * 13]! * 2;
      assert.ok(pointer >= (runs + 1) * 4 + runs * 13);
      if (word[base + pointer] === 0) pointer++;
      const length = word[base + pointer]! * 2;
      assert.ok(length >= 2 && pointer + 1 + length <= 511);
      output.push(semantics(new TextDecoder("utf-16le").decode(word.subarray(next, end)), word.subarray(base + pointer + 1, base + pointer + 1 + length)));
      next = end;
    }
    assert.equal(bte.getUint32(offset + (page + 1) * 4, true), next);
  }
  assert.equal(next, fib.getUint32(28, true));
  assert.equal((next - fib.getUint32(24, true)) / 2, fib.getUint32(76, true));
  return output;
}
const reference = [ ["Before\r", plain], ["A1\x07", cell], ["A2\x07", cell], ["\x07", row], ["B1\x07", cell], ["B2\x07", cell], ["\x07", row], ["After\r", plain] ].map(([text, hex]) => semantics(text!, Buffer.from(hex!, "hex")));

test("exports the recorded editable two-by-two Word97 table and distinct plain control", () => {
  assert.deepEqual(reference.filter(run => run.rowEnd).map(run => run.edges), [[0, 2880, 5759], [0, 2880, 5759]]);
  const input = document(), original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(paragraphs(files.get("/input.doc")!), reference.map(run => ({...run, edges: run.rowEnd ? [0, 2880, 5760] : []})));
  assert.deepEqual(input, original);
  const control = new Map([["/input.docx", document("plain")]]);
  assert.equal(runSofficeCliSync(args, control).exitCode, 0);
  assert.ok(paragraphs(control.get("/input.doc")!).every(run => !run.inTable && !run.rowEnd && run.depth === 0));
  assert.equal(paragraphs(control.get("/input.doc")!).map(run => run.text).join(""), "Before\rAfter\r");
});

test("table bytes and source immutability agree across sync, async, file and command routes", async () => {
  const input = document(), original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  assert.equal((await runSofficeCli(args, files)).exitCode, 0); assert.deepEqual(files.get("/input.doc"), expected);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original); assert.deepEqual(input, original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel", "nested", "merged", "shaded"]) test(`table export fails atomically for ${mode}`, async () => {
  const input = document(mode), keep = encode.encode("KEEP"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.doc", keep);
    const operation = runSofficeFileCli(args, {filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}});
    if (mode === "budget" || mode === "cancel") await assert.rejects(operation);
    else assert.equal((await operation).exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input); assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});

test("table paragraph pages grow, preserve Unicode and empty cells, and reject invalid geometry", () => {
  const rows = Array.from({length: 100}, () => ["😀", ""]);
  const output = paragraphs(writeWord97([{kind: "table", rows, columnWidths: [144, 144]}, {kind: "paragraph", text: "End"}], signal));
  assert.equal(output.filter(run => run.rowEnd).length, rows.length);
  assert.equal(output.map(run => run.text).join(""), "😀\x07\x07\x07".repeat(rows.length) + "End\r");
  for (const widths of [[0, 144], [Infinity, 144], [1000, 1000]]) assert.throws(() => writeWord97([{kind: "table", rows, columnWidths: widths}], signal));
  assert.throws(() => writeWord97([{kind: "image"}], signal), /unsupported/);
  assert.throws(() => writeWord97([{kind: "table", rows, columnWidths: [144, 144]}], AbortSignal.abort()));
});
