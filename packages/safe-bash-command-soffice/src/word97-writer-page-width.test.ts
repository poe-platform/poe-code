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
function input(width?: number, height = 15840) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before</w:t><w:br/><w:t>Target After</w:t></w:r></w:p><w:sectPr><w:pgSz ${width === undefined ? "" : `w:w="${width}"`} w:h="${height}"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)});
}

function widthProperty(bytes: Uint8Array) {
  let width = 12240; // MS-DOC SEP default, also confirmed by the recorded WASM reread.
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0xb01f) width = bytes[at + 2]! | bytes[at + 3]! << 8;
    at += 2 + length;
  }
  return width;
}

// Read MS-DOC FibRgFcLcb97.fcPlcfSed, Plcfsed and SEPX independently of our DOC importer.
function section(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  const offset = fib.getUint32(202, true), length = fib.getUint32(206, true);
  if (!length) return {text, width: 12240, properties: new Uint8Array()};
  assert.equal(length, 20);
  assert.ok(offset + length <= table.length);
  assert.equal(index.getUint32(offset, true), 0);
  assert.equal(index.getUint32(offset + 4, true), fib.getUint32(76, true));
  const position = index.getUint32(offset + 10, true);
  assert.ok(position >= end && position + 2 <= word.length);
  const size = fib.getUint16(position, true);
  assert.ok(position + 2 + size <= word.length);
  const properties = word.subarray(position + 2, position + 2 + size);
  return {text, width: widthProperty(properties), properties};
}

// Compact recorded @matbee/libreoffice-converter 2.7.2 WASM SEPX records.
// Independent DOCX/PDF rereads report 12240 twips / 612pt and 14400 twips / 720pt.
const reference = [
  "3c300040500000425002001fb0d02f20b0e03d21b0a00522b0a0052390a0052490a0053250000031906400307000100000335000002832000e3000",
  "3c300040500000425002001fb0403820b0e03d21b0a00522b0a0052390a0052490a0053250000031906400307000100000335000002832000e3000"
];
it("preserves authored page widths against recorded Word97 section semantics", () => {
  assert.deepEqual(reference.map(bytes => widthProperty(Buffer.from(bytes, "hex"))), [12240, 14400]);
  for (const width of [undefined, 12240, 14400, 10000, 12240]) {
    const source = input(width), original = source.slice(), files = new Map([["/input.docx", source]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const actual = section(files.get("/input.doc")!);
    assert.equal(actual.text, "Before\vTarget After\r");
    assert.equal(actual.width, width ?? 12240);
    assert.deepEqual(source, original);
  }
});

it("preserves other wired section properties when the width changes", () => {
  const properties = [12240, 14400].map(width => {
    const files = new Map([["/input.docx", input(width, 18000)]]);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    return section(files.get("/input.doc")!).properties;
  });
  // The width SPRM precedes the independently authored height and margins.
  assert.deepEqual(properties[1]!.subarray(4), properties[0]);
  assert.ok(Buffer.from(properties[0]!).includes(Buffer.from([0x20, 0xb0, 0x50, 0x46])));
});

it("keeps width-aware command/file and async/sync exports identical", async () => {
  const source = input(14400), original = source.slice(), files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  assert.equal(section(expected).width, 14400);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), expected);
  assert.deepEqual(source, original);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel", "overflow"] as const) it(`keeps width-aware export atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(mode === "overflow" ? 65536 : 14400), keep = encode("KEEP");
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
