import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal, encoder = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function input(bookmark = true, prefix = "Alpha ", before = "") {
  return createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${before}<w:p>${run(prefix)}${bookmark ? '<w:bookmarkStart w:id="17" w:name="SectionAlpha"/>' : ""}${run("Target")}${bookmark ? '<w:bookmarkEnd w:id="17"/>' : ""}${run(" Omega")}</w:p></w:body></w:document>`)});
}
function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// MS-DOC SttbfBkmk, PlcfBkf and PlcfBkl, read independently of our DOC importer.
// Recorded @matbee/libreoffice-converter 2.7.2 export of Alpha Target Omega:
// ccpText=19; name SectionAlpha; CPs [6,19], BKF {ibkl:0,bkc:0}; ends [12,19].
const reference = ["ffff010000000c00530065006300740069006f006e0041006c00700068006100", "060000001300000000000000", "0c00000013000000"];
function inspect(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset);
  const text = new TextDecoder("utf-16le").decode(word.subarray(fib.getUint32(24, true), fib.getUint32(28, true)));
  const records = [21, 22, 23].map(index => {
    const offset = fib.getUint32(154 + index * 8, true), length = fib.getUint32(158 + index * 8, true);
    assert.ok(offset + length <= table.length);
    return table.subarray(offset, offset + length);
  });
  if (!records[0]!.length) {assert.ok(records.every(record => !record.length)); return {text, bookmarks: [], records};}
  const names = new DataView(records[0]!.buffer, records[0]!.byteOffset, records[0]!.byteLength);
  const starts = new DataView(records[1]!.buffer, records[1]!.byteOffset, records[1]!.byteLength);
  const ends = new DataView(records[2]!.buffer, records[2]!.byteOffset, records[2]!.byteLength);
  assert.equal(names.getUint16(0, true), 0xffff);
  assert.equal(names.getUint16(4, true), 0);
  const count = names.getUint16(2, true);
  assert.equal(starts.byteLength, count * 8 + 4);
  assert.equal(ends.byteLength, count * 4 + 4);
  assert.equal(starts.getUint32(count * 4, true), fib.getUint32(76, true));
  assert.equal(ends.getUint32(count * 4, true), fib.getUint32(76, true));
  let at = 6;
  const bookmarks = Array.from({length: count}, (_, index) => {
    const length = names.getUint16(at, true); at += 2;
    const name = new TextDecoder("utf-16le").decode(records[0]!.subarray(at, at + length * 2)); at += length * 2;
    const endIndex = starts.getUint16((count + 1) * 4 + index * 4, true);
    assert.ok(endIndex < count);
    assert.equal(starts.getUint16((count + 1) * 4 + index * 4 + 2, true), 0);
    const start = starts.getUint32(index * 4, true), end = ends.getUint32(endIndex * 4, true);
    return {name, start, end, text: text.slice(start, end)};
  });
  assert.equal(at, names.byteLength);
  return {text, bookmarks, records};
}

test("Word97 retains the named body bookmark with recorded independent Word97 records", () => {
  const source = input(), original = source.slice(), result = inspect(convert(source));
  assert.equal(result.text, "Alpha Target Omega\r");
  assert.deepEqual(result.bookmarks, [{name: "SectionAlpha", start: 6, end: 12, text: "Target"}]);
  assert.deepEqual(result.records.map(record => Buffer.from(record).toString("hex")), reference);
  assert.deepEqual(source, original);
  const plain = inspect(convert(input(false)));
  assert.equal(plain.text, result.text);
  assert.deepEqual(plain.bookmarks, []);
});

test("Word97 bookmark CPs include earlier paragraphs, surrogate pairs and inserted field codes", () => {
  const before = `<w:p><w:fldSimple w:instr=" PAGE ">${run("1")}</w:fldSimple></w:p>`;
  const result = inspect(convert(input(true, "😀 Alpha ", before)));
  const start = result.text.indexOf("Target");
  assert.equal(result.text, "\x13 PAGE \x141\x15\r😀 Alpha Target Omega\r");
  assert.deepEqual(result.bookmarks, [{name: "SectionAlpha", start, end: start + 6, text: "Target"}]);
});

test("Word97 bookmark starts after a preceding field's closing marker", () => {
  const source = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:fldSimple w:instr=" PAGE ">${run("1")}</w:fldSimple><w:bookmarkStart w:id="1" w:name="SectionAlpha"/>${run("Target")}<w:bookmarkEnd w:id="1"/></w:p></w:body></w:document>`)});
  const result = inspect(convert(source)), start = result.text.indexOf("Target");
  assert.deepEqual(result.bookmarks, [{name: "SectionAlpha", start, end: start + 6, text: "Target"}]);
});

test("Word97 bookmark output agrees across byte, file, sync and command routes", async () => {
  const source = input(), original = source.slice(), expected = convert(source);
  const files = new Map([["/input.docx", source]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), expected);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...io})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...io})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel"] as const) test(`Word97 bookmark output stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(), keep = encoder.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    await assert.rejects(runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
