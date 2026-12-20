import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal, encoder = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (complex: boolean, cache = run("1")) => complex
  ? '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PA</w:instrText></w:r><w:r><w:instrText>GE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
  : '<w:fldSimple w:instr=" PAGE ">' + cache + '</w:fldSimple>';
function document(body: string) {
  return createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// Independent MS-DOC record inspection, without our Word importer. Recorded
// @matbee/libreoffice-converter 2.7.2 WASM exports of both PAGE forms contain:
// body "Page \x13 PAGE \x141\x15\r", PlcffldMom below (CPs, then two-byte FLDs).
// Reopening those DOCs in WASM retains begin/PAGE/separate/1/end in DOCX.
const reference = "050000000c0000000e00000010000000132114ff1580";
function inspect(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset, word.byteLength), tables = new DataView(table.buffer, table.byteOffset, table.byteLength);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  assert.equal(text.length, fib.getUint32(76, true));
  const offset = fib.getUint32(282, true), length = fib.getUint32(286, true);
  const plc = table.subarray(offset, offset + length), count = length ? (length - 4) / 6 : 0;
  assert.ok(Number.isInteger(count));
  const records = Array.from({length: count}, (_, index) => ({
    cp: tables.getUint32(offset + index * 4, true),
    marker: table[offset + (count + 1) * 4 + index * 2]!,
    flags: table[offset + (count + 1) * 4 + index * 2 + 1]!
  }));
  if (length) assert.equal(tables.getUint32(offset + count * 4, true), text.length);
  for (const record of records) assert.equal(text.charCodeAt(record.cp), record.marker);
  const special: number[] = [], bold: number[] = [];
  const bte = fib.getUint32(250, true), pages = (fib.getUint32(254, true) - 4) / 8;
  for (let page = 0; page < pages; page++) {
    const at = tables.getUint32(bte + (pages + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + at, 512), runs = fkp.getUint8(511);
    for (let run = 0; run < runs; run++) {
      const pointer = fkp.getUint8((runs + 1) * 4 + run) * 2;
      let spec = false, weight = false;
      for (let p = pointer ? pointer + 1 : 0; pointer && p < pointer + 1 + fkp.getUint8(pointer);) {
        const sprm = fkp.getUint16(p, true), size = [1, 1, 2, 4, 2, 2, 0, 3][sprm >>> 13]!;
        assert.ok(size > 0);
        if (sprm === 0x0855) spec = fkp.getUint8(p + 2) === 1;
        if (sprm === 0x0835) weight = fkp.getUint8(p + 2) === 1;
        p += 2 + size;
      }
      for (let cp = (fkp.getUint32(run * 4, true) - start) / 2; cp < (fkp.getUint32((run + 1) * 4, true) - start) / 2; cp++) {
        if (spec) special.push(cp);
        if (weight) bold.push(cp);
      }
    }
  }
  assert.deepEqual(special, records.map(record => record.cp));
  // PAPX character positions must include the inserted field instructions.
  const pap = fib.getUint32(258, true), paragraphPages = (fib.getUint32(262, true) - 4) / 8;
  assert.equal(tables.getUint32(pap + paragraphPages * 4, true), end);
  return {text, plc: Buffer.from(plc).toString("hex"), records, bold};
}

for (const complex of [false, true]) test(`Word97 retains editable body PAGE matching recorded WASM (${complex})`, () => {
  const input = document(`<w:p>${run("Page ")}${field(complex)}</w:p>`), copy = input.slice();
  const actual = inspect(convert(input));
  assert.equal(actual.text, "Page \x13 PAGE \x141\x15\r");
  assert.equal(actual.plc, reference);
  assert.deepEqual(input, copy);
});

test("Word97 typed Page 1 stays literal", () => {
  const actual = inspect(convert(document(`<w:p>${run("Page 1")}</w:p>`)));
  assert.equal(actual.text, "Page 1\r");
  assert.equal(actual.plc, "");
});

for (const complex of [false, true]) test(`Word97 keeps split caches, adjacent and empty fields, UTF-16 positions and formatting (${complex})`, () => {
  const input = document(`<w:p>${run("😀 Page ")}${field(complex, run("9", "<w:b/>") + run("9"))}${field(complex, "")}${run(" After")}</w:p><w:p>${run("Next")}</w:p>`);
  const actual = inspect(convert(input));
  assert.equal(actual.text, "😀 Page \x13 PAGE \x1499\x15\x13 PAGE \x14\x15 After\rNext\r");
  assert.deepEqual(actual.records.map(record => [record.cp, record.marker, record.flags]), [
    [8, 0x13, 33], [15, 0x14, 0xff], [18, 0x15, 0x80],
    [19, 0x13, 33], [26, 0x14, 0xff], [27, 0x15, 0x80]
  ]);
  assert.ok(actual.bold.includes(16));
  assert.ok(!actual.bold.includes(17));
  assert.ok(!actual.bold.includes(actual.text.indexOf("After")));
  assert.equal(inspect(convert(document(`<w:p>${field(complex, "")}</w:p>`))).records.length, 3);
});

test("Word97 PAGE output agrees across byte, file, sync and command routes", async () => {
  const input = document(`<w:p>${run("Page ")}${field(true)}</w:p>`), original = input.slice(), expected = convert(input);
  for (const route of ["async", "file", "command"] as const) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const files = new Map([["/input.docx", input]]);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(route === "async" ? files.get("/input.doc") : await readFuseFile(fs, "/input.doc"), expected);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(input, original);
    } finally {await fs.destroy();}
  }
});

for (const mode of ["budget", "cancel"] as const) test(`Word97 PAGE publication stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Page ")}${field(true)}</w:p>`), keep = encoder.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.doc", keep);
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
