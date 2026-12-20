import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function input(bottom: number, breaks = false, width = 12240, height = 15840) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr><w:b/><w:i/><w:sz w:val="42"/></w:rPr><w:t>Target</w:t>${breaks ? "<w:br/><w:t>line</w:t>" : ""}</w:r><w:r><w:t xml:space="preserve"> After</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="${height}"/><w:pgMar w:top="1440" w:bottom="${bottom}" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
}

// MS-DOC Plcfsed (FIB pair 6) -> Sed.fcSepx -> SEPX.grpprl.
// Inspect serialized section semantics independently of the Soffice DOC importer.
function section(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength);
  const records = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const offset = fib.getUint32(202, true), length = fib.getUint32(206, true);
  assert.equal(length, 20, "one section must have two CPs and a 12-byte Sed");
  assert.ok(offset + length <= table.length);
  assert.equal(records.getUint32(offset, true), 0);
  assert.equal(records.getUint32(offset + 4, true), fib.getUint32(76, true));
  const pointer = records.getUint32(offset + 10, true);
  const size = fib.getUint16(pointer, true);
  assert.ok(pointer >= fib.getUint32(28, true) && pointer + 2 + size <= word.length);
  return {
    properties: word.subarray(pointer + 2, pointer + 2 + size),
    text: new TextDecoder("utf-16le").decode(word.subarray(fib.getUint32(24, true), fib.getUint32(28, true)))
  };
}
function bottomMargin(properties: Uint8Array) {
  const view = new DataView(properties.buffer, properties.byteOffset, properties.byteLength);
  for (let at = 0; at < properties.length;) {
    const code = view.getUint16(at, true), length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= properties.length);
    if (code === 0x9024) return view.getInt16(at + 2, true); // sprmSDyaBottom, twips.
    at += 2 + length;
  }
  assert.fail("missing sprmSDyaBottom");
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM SEPX bytes. Its independent
// DOCX readback reports 1440/2160 twips. The 46-line flow control reopens
// as one page at 1440 twips and two pages (44+2 lines) at 2160 twips.
const reference = [
  "3c300040500000425002001fb0d02f20b0e03d21b0a00522b0a0052390a0052490a0053250000031906400307000100000335000002832000e3000",
  "3c300040500000425002001fb0d02f20b0e03d21b0a00522b0a0052390a005249070083250000031906400307000100000335000002832000e3000"
];
it("writes authored bottom margins matching recorded Word97 section semantics", () => {
  assert.deepEqual(reference.map(value => bottomMargin(Buffer.from(value, "hex"))), [1440, 2160]);
  for (const bottom of [1440, 2160, 2197, 0, 32767]) {
    const source = input(bottom), original = source.slice(), files = new Map([["/input.docx", source]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = section(files.get("/input.doc")!);
    assert.equal(bottomMargin(output.properties), bottom);
    assert.equal(output.text, "Before Target After\r");
    assert.deepEqual(source, original);
  }
});

it("preserves wired page dimensions and other margins when changing the bottom margin", () => {
  for (const bottom of [1440, 2160]) {
    const files = new Map([["/input.docx", input(bottom, false, 14400, 18000)]]);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual([...section(files.get("/input.doc")!).properties], [
      0x1f, 0xb0, 0x40, 0x38, // Page width: 14400 twips.
      0x20, 0xb0, 0x50, 0x46, // Page height: 18000 twips.
      0x21, 0xb0, 0xa0, 0x05, // Left margin: 1440 twips.
      0x22, 0xb0, 0xa0, 0x05, // Right margin: 1440 twips.
      0x23, 0x90, 0xa0, 0x05, // Top margin: 1440 twips.
      0x24, 0x90, bottom & 255, bottom >>> 8
    ]);
  }
});

it("keeps bottom margins, manual breaks, and identical bytes across sync/async/file/command exports", async () => {
  const source = input(2160, true), original = source.slice(), files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  assert.equal(bottomMargin(section(expected).properties), 2160);
  assert.equal(section(expected).text, "Before Target\vline After\r");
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

for (const mode of ["budget", "cancel", "overflow"] as const) it(`keeps margin export atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(mode === "overflow" ? 32768 : 2160), keep = encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    if (mode === "cancel") controller.abort();
    const result = runSofficeFileCli(args, {
      filesystem: fs, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    });
    if (mode === "overflow") assert.equal((await result).exitCode, 1);
    else await assert.rejects(result);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
  } finally {await fs.destroy();}
});
