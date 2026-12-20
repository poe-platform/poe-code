import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function input(height: number) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/><w:strike/><w:color w:val="C00000"/><w:sz w:val="48"/></w:rPr><w:t>Target</w:t><w:br/><w:t>後😀</w:t></w:r><w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
}

function heightProperty(bytes: Uint8Array) {
  let height = 15840;
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0xb020) height = bytes[at + 2]! | bytes[at + 3]! << 8;
    at += 2 + length;
  }
  return height;
}

// Inspect MS-DOC FibRgFcLcb97.fcPlcfSed, Plcfsed and SEPX directly.
// No Soffice DOC importer or PDF renderer participates in this assertion.
function section(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength), index = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  assert.equal(new TextDecoder("utf-16le").decode(word.subarray(start, end)), "Before Target\v後😀 After\r");
  const offset = fib.getUint32(202, true), length = fib.getUint32(206, true);
  if (!length) return {height: 15840, content: word.subarray(start)};
  assert.equal(length, 20); // two CPs and one 12-byte Sed.
  assert.ok(offset + length <= table.length);
  assert.equal(index.getUint32(offset, true), 0);
  assert.equal(index.getUint32(offset + 4, true), fib.getUint32(76, true));
  const sepx = index.getUint32(offset + 10, true), size = fib.getUint16(sepx, true);
  assert.ok(sepx >= end && sepx + 2 + size <= word.length);
  assert.equal(index.getUint32(offset + 16, true), 0xffffffff);
  return {height: heightProperty(word.subarray(sepx + 2, sepx + 2 + size)), content: word.subarray(start, sepx)};
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM SEPX records. Its DOCX
// readback reports 15840/18000 twips; PDF readback is 612x792/612x900 points.
const reference = [
  "3c300040500000425002001fb0d02f20b0e03d21b0a00522b0a0052390a0052490a0053250000031906400307000100000335000002832000e3000",
  "3c300040500000425002001fb0d02f20b0504621b0a00522b0a0052390a0052490a0053250000031906400307000100000335000002832000e3000"
];
it("preserves authored Word97 page heights with neighboring plain controls", () => {
  assert.deepEqual(reference.map(bytes => heightProperty(Buffer.from(bytes, "hex"))), [15840, 18000]);
  let content: Uint8Array | undefined;
  for (const height of [15840, 18000, 19001, 15840]) {
    const source = input(height), original = source.slice(), files = new Map([["/input.docx", source]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const actual = section(files.get("/input.doc")!);
    assert.equal(actual.height, height);
    content ??= actual.content;
    assert.deepEqual(actual.content, content, "text, manual breaks and character FKPs remain unchanged");
    assert.deepEqual(files.get("/input.docx"), original);
  }
});

it("keeps page height identical through sync, async, file and command exports", async () => {
  const source = input(18000), original = source.slice(), files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  assert.equal(section(expected).height, 18000);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), expected);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel", "overflow"] as const) it(`keeps page-height export atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input(mode === "overflow" ? 65536 : 18000), keep = encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    const result = runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    });
    if (mode === "overflow") assert.equal((await result).exitCode, 1);
    else await assert.rejects(result);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
