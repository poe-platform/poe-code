import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal, encode = new TextEncoder();
const target = "Target\tTab position";
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
const tabs = '<w:tabs><w:tab w:val="left" w:pos="1440"/></w:tabs>';
function input(property = tabs, styles = "") {
  const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t>${text.replaceAll("\t", "</w:t><w:tab/><w:t>")}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("Before")}${paragraph(target, property)}${paragraph("After")}</w:body></w:document>`),
    "word/styles.xml": encode.encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  });
}

function tabStops(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint16(0, true), 0, "Normal paragraph style");
  const stops: number[] = [];
  for (let at = 2; at + 1 < bytes.length;) {
    const code = view.getUint16(at, true);
    if (!code) break;
    const fixed = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    const length = fixed || 1 + bytes[at + 2]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0xc60d) {
      assert.equal(bytes[at + 3], 0, "no inherited Normal stops to delete");
      const count = bytes[at + 4]!;
      assert.equal(length, 3 + count * 3);
      for (let index = 0; index < count; index++) {
        assert.equal(bytes[at + 5 + count * 2 + index], 0, "left tab without a leader");
        stops.push(view.getInt16(at + 5 + index * 2, true));
      }
    }
    at += 2 + length;
  }
  return stops;
}

// Inspect MS-DOC PlcBtePapx/PapxFkp directly, independently of our DOC importer.
function paragraphs(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), bte = new DataView(table.buffer, table.byteOffset);
  const offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; stops: number[]}[] = [];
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
      const stops = length >= 2 ? tabStops(fkp.subarray(pointer + header, pointer + header + length)) : [];
      const text = new TextDecoder("utf-16le").decode(word.subarray(previous, next));
      assert.ok(text.endsWith("\r"), "formatting ranges end at a paragraph boundary");
      result.push(...text.slice(0, -1).split("\r").map(text => ({text: text + "\r", stops})));
      previous = next;
    }
    assert.equal(bte.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, fib.getUint32(28, true));
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM PAPX payloads (including istd).
// Its independent DOC -> DOCX reread retains w:tab w:val="left" w:pos="1440" only on Target.
const reference = ["0000032400612400412400", "00000324006124000dc6050001a00500412400", "0000032400612400412400"];
const expected = [{text: "Before\r", stops: []}, {text: target + "\r", stops: [1440]}, {text: "After\r", stops: []}];
it("preserves the recorded left stop and actual tab while leaving default-tab controls unchanged", () => {
  assert.deepEqual(reference.map(hex => tabStops(Buffer.from(hex, "hex"))), [[], [1440], []]);
  const files = new Map([["/input.docx", input()]]), original = files.get("/input.docx")!.slice();
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(paragraphs(files.get("/input.doc")!), expected);
  assert.deepEqual(files.get("/input.docx"), original);
  const plain = new Map([["/input.docx", input("")]]);
  assert.equal(runSofficeCliSync(args, plain).exitCode, 0);
  assert.deepEqual(paragraphs(plain.get("/input.doc")!), expected.map(run => ({...run, stops: []})));
});

it("resolves inherited left stops and explicit clears", () => {
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr>${tabs}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
  for (const [property, stops] of [
    ['<w:pStyle w:val="Child"/>', [1440]],
    ['<w:pStyle w:val="Child"/><w:tabs><w:tab w:val="clear" w:pos="1440"/></w:tabs>', []]
  ] as const) {
    const files = new Map([["/input.docx", input(property, styles)]]);
    assert.equal(runSofficeCliSync(args, files).exitCode, 0);
    assert.deepEqual(paragraphs(files.get("/input.doc")!), expected.map((run, index) => ({...run, stops: index === 1 ? stops : []})));
  }
});

it("keeps multiple left stops across formatting pages, blank paragraphs and UTF-16 line breaks", () => {
  const blocks = Array.from({length: 100}, (_, index) => ({kind: "paragraph" as const, text: index % 3 ? "😀\r\nTarget\t後" : "",
    tabStops: index % 2 ? [{position: -32768 / 20, alignment: "left" as const}, {position: 32767 / 20, alignment: "left" as const}] : []}));
  assert.deepEqual(paragraphs(writeWord97(blocks, signal)), blocks.map(block => ({text: block.text.replaceAll("\r\n", "\n").replaceAll("\n", "\v") + "\r", stops: block.tabStops.map(stop => Math.round(stop.position * 20))})));
});

it("keeps tabbed DOC bytes identical through sync, async, file and command exports", async () => {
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
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});

for (const mode of ["range", "budget", "cancel"] as const) it(`preserves source and destination on tab export ${mode} failure`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(mode === "range" ? '<w:tabs><w:tab w:val="left" w:pos="32768"/></w:tabs>' : undefined), keep = encode.encode("KEEP");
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

it("bounds the tab count and signed positions without truncating them", () => {
  for (const position of [-32769 / 20, 32768 / 20, NaN, Infinity])
    assert.throws(() => writeWord97([{kind: "paragraph", text: target, tabStops: [{position, alignment: "left"}]}], signal), /tab stop.*signed 16-bit/);
  const stops = Array.from({length: 64}, (_, index) => ({position: index * 10, alignment: "left" as const}));
  assert.deepEqual(paragraphs(writeWord97([{kind: "paragraph", text: target, tabStops: stops}], signal))[0]!.stops, stops.map(stop => stop.position * 20));
  assert.throws(() => writeWord97([{kind: "paragraph", text: target, tabStops: [...stops, {position: 640, alignment: "left"}]}], signal), /more than 64 stops/);
});
