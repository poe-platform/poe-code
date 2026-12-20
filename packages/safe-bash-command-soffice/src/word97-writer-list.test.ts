import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal, encode = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function input(numbered = true, inherited = false) {
  const num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const properties = numbered ? inherited ? '<w:pStyle w:val="List"/>' : num : "";
  return createStoredZipArchive({
    "word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Before")}${paragraph("Alpha", properties)}${paragraph("Beta", properties)}${paragraph("After", inherited ? '<w:pStyle w:val="List"/><w:numPr><w:numId w:val="0"/></w:numPr>' : "")}</w:body></w:document>`),
    "word/styles.xml": encode.encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="List"><w:pPr>${num}</w:pPr></w:style></w:styles>`),
    "word/numbering.xml": encode.encode('<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>')
  });
}
function listProperties(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let list = 0, level = 0;
  for (let at = 2; at + 1 < bytes.length;) {
    const code = view.getUint16(at, true);
    if (!code) break;
    const length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0x460b) list = view.getInt16(at + 2, true);
    if (code === 0x260a) level = bytes[at + 2]!;
    at += 2 + length;
  }
  return {list, level};
}
function levelDefinition(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = 28 + bytes[24]! + bytes[25]!;
  const length = view.getUint16(at, true);
  return {start: view.getUint32(0, true), format: bytes[4], alignment: bytes[5]! & 3,
    placeholder: bytes[6], suffix: bytes[15], text: new TextDecoder("utf-16le").decode(bytes.subarray(at + 2, at + 2 + length * 2))};
}
function definitions(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), view = new DataView(table.buffer, table.byteOffset);
  const at = fib.getUint32(154 + 73 * 8, true), length = fib.getUint32(158 + 73 * 8, true);
  if (!length) return [];
  const count = view.getUint16(at, true);
  assert.equal(length, 2 + count * 28, "PlfLst length covers LSTF records only");
  const override = fib.getUint32(154 + 74 * 8, true);
  assert.equal(view.getUint32(override, true), count);
  assert.equal(fib.getUint32(158 + 74 * 8, true), 4 + count * 20);
  let cursor = at + length;
  return Array.from({length: count}, (_, index) => {
    const record = at + 2 + index * 28;
    assert.equal(table[record + 26]! & 1, 1, "simple single-level list");
    assert.equal(view.getUint32(override + 4 + index * 16, true), view.getUint32(record, true));
    assert.equal(table[override + 4 + index * 16 + 12], 0, "no level overrides");
    assert.equal(view.getInt32(override + 4 + count * 16 + index * 4, true), -1);
    const definition = levelDefinition(table.subarray(cursor));
    cursor += 30 + table[cursor + 24]! + table[cursor + 25]! + definition.text.length * 2;
    return definition;
  });
}
// Inspect MS-DOC PlcBtePapx/PapxFkp directly, independently of our DOC importer.
function paragraphs(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), bte = new DataView(table.buffer, table.byteOffset);
  const offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; list: number; level: number}[] = [];
  let previous = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(bte.getUint32(offset + page * 4, true), previous);
    const position = bte.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = word.subarray(position, position + 512), view = new DataView(fkp.buffer, fkp.byteOffset), runs = fkp[511]!;
    for (let run = 0; run < runs; run++) {
      assert.equal(view.getUint32(run * 4, true), previous);
      const next = view.getUint32(run * 4 + 4, true);
      const pointer = fkp[(runs + 1) * 4 + run * 13]! * 2;
      assert.ok(pointer >= (runs + 1) * 4 + runs * 13);
      const cb = fkp[pointer]!, header = cb ? 1 : 2, length = cb ? cb * 2 - 1 : fkp[pointer + 1]! * 2;
      assert.ok(length >= 1 && pointer + header + length <= 511);
      assert.equal(fkp[pointer + header], 0, "Normal paragraph style");
      const properties = length >= 2 ? listProperties(fkp.subarray(pointer + header, pointer + header + length)) : {list: 0, level: 0};
      const text = new TextDecoder("utf-16le").decode(word.subarray(previous, next));
      assert.ok(text.endsWith("\r"), "formatting ranges end at a paragraph boundary");
      result.push(...text.slice(0, -1).split("\r").map(text => ({text: text + "\r", ...properties})));
      previous = next;
    }
    assert.equal(bte.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, fib.getUint32(28, true));
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM output for the same
// Before / Alpha / Beta / After decimal list. Its independent DOCX reread has
// numPr(1,0) on the two items and abstractNum decimal/start=1/lvlText="%1.".
const referencePapx = ["0000032400612400412400", "00000a26000b460100032400612400412400", "00000a26000b460100032400612400412400", "0000032400612400412400"];
const referenceLevel = "010000000000010000000000000000000000000000000000001000005e84d002608498fe15c6050001d00206020000002e00";
const expected = ["Before", "Alpha", "Beta", "After"].map((text, index) => ({text: text + "\r", ...listProperties(Buffer.from(referencePapx[index]!, "hex"))}));
const decimal = {start: 1, format: 0, alignment: 0, placeholder: 1, suffix: 0, text: "\0."};
it("preserves an editable decimal list matching the recorded WASM records", () => {
  assert.deepEqual(levelDefinition(Buffer.from(referenceLevel, "hex")), decimal);
  for (const inherited of [false, true]) {
    const source = input(true, inherited), original = source.slice(), files = new Map([["/input.docx", source]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), expected);
    assert.deepEqual(definitions(files.get("/input.doc")!), [decimal]);
    assert.deepEqual(source, original);
  }
  const plain = new Map([["/input.docx", input(false)]]);
  assert.equal(runSofficeCliSync(args, plain).exitCode, 0);
  assert.deepEqual(paragraphs(plain.get("/input.doc")!), expected.map(item => ({...item, list: 0})));
  assert.deepEqual(definitions(plain.get("/input.doc")!), []);
});
it("keeps list DOC bytes identical through sync, async, file and command exports", async () => {
  const source = input(), original = source.slice(), files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const bytes = files.get("/input.doc")!;
  assert.deepEqual(paragraphs(bytes), expected);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), bytes);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), bytes);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), bytes);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
for (const mode of ["budget", "cancel"] as const) it(`keeps list source and destination on ${mode} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input(), keep = encode.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    if (mode === "cancel") controller.abort();
    await assert.rejects(runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {assert.fail("no success on failure");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
  } finally {await fs.destroy();}
});

it("keeps separate list identities and paragraph resets across formatting pages", () => {
  const blocks = Array.from({length: 100}, (_, index) => ({kind: "paragraph" as const,
    text: index % 5 ? "Alpha\nBeta" : "", decimalListId: index % 3 ? String(index % 2) : undefined}));
  const bytes = writeWord97(blocks, signal);
  assert.deepEqual(paragraphs(bytes), blocks.map(block => ({text: block.text.replaceAll("\n", "\v") + "\r",
    list: block.decimalListId === undefined ? 0 : block.decimalListId === "1" ? 1 : 2, level: 0})));
  assert.deepEqual(definitions(bytes), [decimal, decimal]);
});
