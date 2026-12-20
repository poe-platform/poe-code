import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";

const signal = new AbortController().signal;
const encode = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function document(bold: boolean) {
  return createStoredZipArchive({"word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr>${bold ? "<w:b/>" : ""}</w:rPr><w:t>Target</w:t></w:r><w:r><w:rPr><w:b w:val="0"/></w:rPr><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)});
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM Word97 CHPX payloads.
// Reopening its DOC as DOCX retains <w:b/> only on Target. Plain has one run.
// These are independent reference bytes, not output from our DOC importer.
const reference = [
  {text: "Before ", chpx: "434a18004f4a0500514a0500"},
  {text: "Target", chpx: "434a18003508014f4a0500514a0500"},
  {text: " After", chpx: "434a18004f4a0500514a0500"}
];
function boldProperty(bytes: Uint8Array): boolean {
  let bold = false;
  for (let at = 0; at < bytes.length;) {
    const code = bytes[at]! | bytes[at + 1]! << 8;
    const size = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
    assert.ok(size > 0 && at + 2 + size <= bytes.length);
    if (code === 0x0835) {assert.ok(bytes[at + 2] === 0 || bytes[at + 2] === 1); bold = bytes[at + 2] === 1;}
    at += 2 + size;
  }
  return bold;
}
function characterRuns(bytes: Uint8Array) {
  assert.deepEqual([...bytes.subarray(0, 8)], [208, 207, 17, 224, 161, 177, 26, 225]);
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength), bte = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const position = fib.getUint32(250, true), count = (fib.getUint32(254, true) - 4) / 8;
  const runs: {text: string; bold: boolean}[] = [];
  let next = fib.getUint32(24, true);
  for (let page = 0; page < count; page++) {
    assert.equal(bte.getUint32(position + page * 4, true), next);
    const offset = bte.getUint32(position + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + offset, 512), length = fkp.getUint8(511);
    for (let run = 0; run < length; run++) {
      assert.equal(fkp.getUint32(run * 4, true), next);
      const end = fkp.getUint32((run + 1) * 4, true), pointer = fkp.getUint8((length + 1) * 4 + run) * 2;
      assert.ok(end > next);
      if (pointer) assert.ok(pointer >= (length + 1) * 4 + length && pointer + 1 + fkp.getUint8(pointer) <= 511);
      const properties = pointer ? word.subarray(offset + pointer + 1, offset + pointer + 1 + fkp.getUint8(pointer)) : new Uint8Array();
      runs.push({text: new TextDecoder("utf-16le").decode(word.subarray(next, end)), bold: boldProperty(properties)});
      next = end;
    }
    assert.equal(bte.getUint32(position + (page + 1) * 4, true), next);
  }
  assert.equal(next, fib.getUint32(28, true));
  return runs;
}

test("DOCX to Word97 preserves the recorded bold run and plain neighbors", () => {
  const files = new Map([["/input.docx", document(true)]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const expected = reference.map(run => ({text: run.text, bold: boldProperty(Buffer.from(run.chpx, "hex"))}));
  expected[2]!.text += "\r";
  assert.deepEqual(characterRuns(files.get("/input.doc")!), expected);
  const plain = new Map([["/input.docx", document(false)]]);
  assert.equal(runSofficeCliSync(args, plain).exitCode, 0);
  assert.deepEqual(characterRuns(plain.get("/input.doc")!), [{text: "Before Target After\r", bold: false}]);
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOC -> DOCX readbacks
// retain these exact paragraphs, including boundary spaces and empty paragraphs.
for (const [name, paragraphs] of Object.entries({
  plain: ["Alpha", "Beta"], leading: ["  Alpha", "Beta"], trailing: ["Alpha  ", "Beta"],
  internal: ["Al  pha", "Beta"], breakspaces: ["  Alpha  \n  Beta  "],
  blankparas: ["Alpha", "", "", "Beta"], spacesonly: ["Alpha", "   ", "Beta"],
  unicode: ["café αβ Ж", "Beta"]
})) test(`DOCX to Word97 preserves literal ${name} text`, () => {
  const body = paragraphs.map(text => `<w:p><w:r><w:t xml:space="preserve">${text.replaceAll("\n", '</w:t><w:br/><w:t xml:space="preserve">')}</w:t></w:r></w:p>`).join("");
  const input = createStoredZipArchive({"word/document.xml": encode.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(characterRuns(files.get("/input.doc")!), [{text: paragraphs.join("\r").replaceAll("\n", "\v") + "\r", bold: false}]);
  assert.deepEqual(files.get("/input.docx"), original);
});

const boundaryInput = createStoredZipArchive({"word/document.xml": encode.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">  😀 </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve"> Alpha  </w:t></w:r><w:r><w:br/></w:r><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">  Beta </w:t></w:r><w:r><w:t xml:space="preserve">  </w:t></w:r></w:p><w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">   </w:t></w:r></w:p><w:p/></w:body></w:document>')});
const boundaryRuns = [
  {text: "  😀 ", bold: false}, {text: " Alpha  ", bold: true},
  {text: "\v", bold: false}, {text: "  Beta ", bold: true},
  {text: "  \r", bold: false}, {text: "   ", bold: true}, {text: "\r\r", bold: false}
];

test("DOCX to Word97 keeps formatting on boundary spaces without shifting UTF-16 run offsets", () => {
  const files = new Map([["/input.docx", boundaryInput]]);
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(characterRuns(files.get("/input.doc")!), boundaryRuns);
});

test("Word97 bold boundaries use normalized UTF-16 offsets and reset between paragraphs", () => {
  const bytes = writeWord97([
    {kind: "paragraph", text: "A\r\n😀B\nC", styles: [{start: 3, end: 6, bold: true, italic: false}]},
    {kind: "paragraph", text: "Next"}, {kind: "paragraph", text: ""}
  ], signal);
  assert.deepEqual(characterRuns(bytes), [
    {text: "A\v", bold: false}, {text: "😀B", bold: true}, {text: "\vC\rNext\r\r", bold: false}
  ]);
  assert.deepEqual(characterRuns(writeWord97([], signal)), [{text: "\r", bold: false}]);
});

test("Word97 character pages and their index grow without losing alternating runs", () => {
  const text = "x".repeat(2001), styles = Array.from({length: text.length}, (_, start) => ({start, end: start + 1, bold: start % 2 === 0, italic: false}));
  const runs = characterRuns(writeWord97([{kind: "paragraph", text, styles}], signal));
  assert.deepEqual(runs, [...styles.map(style => ({text: "x", bold: style.bold})), {text: "\r", bold: false}]);
});

test("Word97 export is byte-identical across command, file, async and sync routes", async () => {
  const input = boundaryInput, original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  assert.deepEqual(characterRuns(expected), boundaryRuns);
  for (const route of ["async", "file", "command"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const files = new Map([["/input.docx", input]]);
      let stdout = "", stderr = "";
      const io = {stdout: {async write(bytes: Uint8Array) {stdout += new TextDecoder().decode(bytes);}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.ok(("stdout" in result ? result.stdout : stdout).includes("MS Word 97"));
      assert.deepEqual(route === "async" ? files.get("/input.doc") : await readFuseFile(fs, "/input.doc"), expected);
      assert.deepEqual(input, original);
      assert.deepEqual(files.get("/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

for (const mode of ["budget", "cancel"] as const) test(`bold Word97 export preserves source and destination on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = document(true), keep = encode.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.doc", keep);
    await assert.rejects(runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
