import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal, encode = new TextEncoder();
const target = "Target paragraph with ordinary words. ".repeat(5);
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function input(property = '<w:ind w:left="720"/>', styles = "") {
  const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Before")}${paragraph(target, property)}${paragraph("After")}<w:sectPr><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode.encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  });
}

function leftIndent(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(0, true), 0, "Normal paragraph style");
  let left = 0;
  for (let at = 2; at + 1 < bytes.length;) {
    const code = view.getUint16(at, true);
    if (!code) break;
    const length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0x845e || code === 0x840e) left = view.getInt16(at + 2, true);
    at += 2 + length;
  }
  return left;
}

// Inspect MS-DOC PlcBtePapx/PapxFkp directly, independently of our DOC importer.
function paragraphs(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), bte = new DataView(table.buffer, table.byteOffset);
  const offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; left: number}[] = [];
  let previous = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(bte.getUint32(offset + page * 4, true), previous);
    const position = bte.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = word.subarray(position, position + 512), view = new DataView(fkp.buffer, fkp.byteOffset), runs = fkp[511]!;
    for (let run = 0; run < runs; run++) {
      assert.equal(view.getUint32(run * 4, true), previous);
      const next = view.getUint32(run * 4 + 4, true);
      let pointer = fkp[(runs + 1) * 4 + run * 13]! * 2;
      assert.ok(pointer >= (runs + 1) * 4 + runs * 13);
      const odd = fkp[pointer]!;
      if (odd === 0) pointer++;
      // Legacy default-only records include the two-byte zero istd.
      const length = odd ? Math.max(2, odd * 2 - 1) : fkp[pointer]! * 2;
      assert.ok(length >= 2 && pointer + 1 + length <= 511);
      const left = leftIndent(fkp.subarray(pointer + 1, pointer + 1 + length));
      const text = new TextDecoder("utf-16le").decode(word.subarray(previous, next));
      assert.ok(text.endsWith("\r"), "formatting ranges end at a paragraph boundary");
      result.push(...text.slice(0, -1).split("\r").map(text => ({text: text + "\r", left})));
      previous = next;
    }
    assert.equal(bte.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, fib.getUint32(28, true));
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PAPX payloads (including istd).
// The independent DOC -> DOCX reread retains w:ind w:left="720" only on Target.
const reference = ["0000032400612400412400", "00000324006124005e84d002412400", "0000032400612400412400"];
const expected = [{text: "Before\r", left: 0}, {text: target + "\r", left: 720}, {text: "After\r", left: 0}];
it("preserves the recorded paragraph left indent and resets its neighbors", () => {
  assert.deepEqual(reference.map(hex => leftIndent(Buffer.from(hex, "hex"))), [0, 720, 0]);
  const files = new Map([["/input.docx", input()]]), original = files.get("/input.docx")!.slice();
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(paragraphs(files.get("/input.doc")!), expected);
  assert.deepEqual(files.get("/input.docx"), original);
  const plain = new Map([["/input.docx", input("")]]);
  assert.equal(runSofficeCliSync(args, plain).exitCode, 0);
  assert.deepEqual(paragraphs(plain.get("/input.doc")!), expected.map(run => ({...run, left: 0})));
});

it("resolves inherited left indents, start aliases and explicit zero overrides", () => {
  const styles = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:ind w:left="720"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>';
  for (const [property, left] of [['<w:pStyle w:val="Child"/>', 720], ['<w:pStyle w:val="Child"/><w:ind w:left="0"/>', 0], ['<w:ind w:left="1440" w:start="-360"/>', -360]] as const) {
    const files = new Map([["/input.docx", input(property, styles)]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), expected.map((run, index) => ({...run, left: index === 1 ? left : 0})));
  }
});

it("keeps signed twip indents across formatting pages, blank paragraphs and line breaks", () => {
  const blocks = Array.from({length: 100}, (_, index) => ({kind: "paragraph" as const, text: index % 3 ? "😀\r\nTarget\n後" : "", indent: {left: (index % 2 ? 32767 : -32768) / 20, firstLine: 0}}));
  assert.deepEqual(paragraphs(writeWord97(blocks, signal)), blocks.map(block => ({text: block.text.replaceAll("\r\n", "\n").replaceAll("\n", "\v") + "\r", left: Math.round(block.indent.left * 20)})));
});

it("keeps indented DOC bytes identical through sync, async, file and command exports", async () => {
  const source = input(), original = source.slice(), files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const bytes = files.get("/input.doc")!;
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
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});

for (const mode of ["range", "budget", "cancel"] as const) it(`preserves source and destination on indent export ${mode} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(mode === "range" ? '<w:ind w:left="32768"/>' : undefined), keep = encode.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    if (mode === "cancel") controller.abort();
    let stdout = "";
    const operation = runSofficeFileCli(args, {filesystem: fs, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write() {}}
    });
    if (mode === "range") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation);
    assert.equal(stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
  } finally {await fs.destroy();}
});
