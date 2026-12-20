import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal;
const encode = (text: string) => new TextEncoder().encode(text);
function input(alignment: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr><w:r><w:t>Target</w:t></w:r></w:p><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
}

function alignment(bytes: Uint8Array) {
  let value = 0;
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(length > 0 && at + 2 + length <= bytes.length);
    if (code === 0x2403 || code === 0x2461) value = bytes[at + 2]!;
    at += 2 + length;
  }
  return value;
}

// Inspect MS-DOC PlcBtePapx/PapxFkp, independently of the Soffice DOC importer.
function paragraphs(doc: Uint8Array) {
  const streams = readCfb(doc, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  const end = fib.getUint32(28, true), offset = fib.getUint32(258, true), count = (fib.getUint32(262, true) - 4) / 8;
  const result: {text: string; alignment: number}[] = [];
  let previous = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(index.getUint32(offset + page * 4, true), previous);
    const position = index.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = word.subarray(position, position + 512), view = new DataView(fkp.buffer, fkp.byteOffset);
    const runs = fkp[511]!;
    assert.ok(runs > 0);
    for (let run = 0; run < runs; run++) {
      assert.equal(view.getUint32(run * 4, true), previous);
      const next = view.getUint32(run * 4 + 4, true), property = fkp[(runs + 1) * 4 + run * 13]! * 2;
      assert.ok(next > previous && next <= end);
      assert.ok(property >= (runs + 1) * 4 + runs * 13);
      const cb = fkp[property]!, start = property + (cb ? 1 : 2), length = cb ? cb * 2 - 1 : fkp[property + 1]! * 2;
      assert.ok(length >= 1 && start + length <= 511);
      assert.equal(view.getUint16(start, true), 0, "Normal paragraph style");
      const value = alignment(fkp.subarray(start + 2, start + length));
      const text = new TextDecoder("utf-16le").decode(word.subarray(previous, next));
      assert.ok(text.endsWith("\r"));
      result.push(...text.slice(0, -1).split("\r").map(text => ({text, alignment: value})));
      previous = next;
    }
    assert.equal(index.getUint32(offset + (page + 1) * 4, true), previous);
  }
  assert.equal(previous, end);
  return result;
}

// Actual @matbee/libreoffice-converter 2.7.2 WASM Target PAPX records (without istd).
// Independent DOCX readback gives left / center / right / both; Before and After
// always use 032400612400412400. PJc80 and PJc carry the same selector.
const reference = ["032400612400412400", "032401612401412400", "032402612402412400", "032403612403412400"];
for (const [value, name] of ["left", "center", "right", "both"].entries()) it(`preserves recorded ${name} paragraph alignment and resets the following paragraph`, () => {
  assert.equal(alignment(Buffer.from(reference[value]!, "hex")), value);
  const source = input(name), original = source.slice(), files = new Map([["/input.docx", source]]);
  const result = runSofficeCliSync(["--convert-to", "doc", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(paragraphs(files.get("/input.doc")!), [
    {text: "Before", alignment: 0}, {text: "Target", alignment: value}, {text: "After", alignment: 0}
  ]);
  assert.deepEqual(source, original);
});

it("resolves inherited DOCX alignment and an explicit left reset", () => {
  const source = createStoredZipArchive({
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Centered"><w:pPr><w:jc w:val="center"/></w:pPr></w:style></w:styles>'),
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Centered"/></w:pPr><w:r><w:t>Inherited</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Centered"/><w:jc w:val="left"/></w:pPr><w:r><w:t>Reset</w:t></w:r></w:p></w:body></w:document>')
  });
  const files = new Map([["/input.docx", source]]);
  const result = runSofficeCliSync(["--convert-to", "doc", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(paragraphs(files.get("/input.doc")!), [{text: "Inherited", alignment: 1}, {text: "Reset", alignment: 0}]);
});

it("keeps alignment boundaries through UTF-16, CRLF, headings and empty paragraphs", () => {
  assert.deepEqual(paragraphs(writeWord97([
    {kind: "heading", text: "😀\r\nTarget\n後", alignment: "center"},
    {kind: "paragraph", text: "", alignment: "right"},
    {kind: "paragraph", text: "終"}, {kind: "paragraph", text: "", alignment: "both"}
  ], signal)), [
    {text: "😀\vTarget\v後", alignment: 1}, {text: "", alignment: 2},
    {text: "終", alignment: 0}, {text: "", alignment: 3}
  ]);
  assert.deepEqual(paragraphs(writeWord97([], signal)), [{text: "", alignment: 0}]);
});

it("packs alternating paragraph alignments across formatting pages without losing text", () => {
  const alignments = [undefined, "center", "right", "both"] as const;
  const blocks = Array.from({length: 320}, (_, i) => ({kind: "paragraph" as const, text: `Paragraph ${i}`, alignment: alignments[i % 4]}));
  assert.deepEqual(paragraphs(writeWord97(blocks, signal)), blocks.map((block, i) => ({text: block.text, alignment: i % 4})));
});

it("keeps aligned DOCX command/file and async/sync exports identical and sources unchanged", async () => {
  const source = input("center"), original = source.slice(), args = ["--headless", "--convert-to", "doc", "/input.docx"];
  const files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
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

for (const mode of ["budget", "cancel"] as const) it(`keeps aligned DOC export atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = input("both"), keep = encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    await assert.rejects(runSofficeFileCli(["--convert-to", "doc", "/input.docx"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
  } finally {await fs.destroy();}
});
