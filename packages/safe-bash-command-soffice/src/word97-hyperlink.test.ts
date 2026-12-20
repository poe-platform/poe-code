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
const target = "https://example.com/guide";
const link = (label = run("Target")) => `<w:hyperlink r:id="link">${label}</w:hyperlink>`;
function document(body: string, url = target) {
  return createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encoder.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${url}" TargetMode="External"/></Relationships>`)
  });
}
function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM export and DOCX/PDF reread:
// exactly Target links to the external URL; Alpha/Omega remain outside the field.
// Inspect MS-DOC records directly, independently of our Word importer.
const referenceData = "a50000004400000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000d0c9ea79f9bace118c8200aa004ba90b0200000003000000e0c9ea79f9bace118c8200aa004ba90b34000000680074007400700073003a002f002f006500780061006d0070006c0065002e0063006f006d002f00670075006900640065000000";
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
  const special: number[] = [], bold: number[] = [], dataRuns: {cp: number; offset: number}[] = [];
  const bte = fib.getUint32(250, true), pages = (fib.getUint32(254, true) - 4) / 8;
  for (let page = 0; page < pages; page++) {
    const at = tables.getUint32(bte + (pages + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + at, 512), runs = fkp.getUint8(511);
    for (let run = 0; run < runs; run++) {
      const pointer = fkp.getUint8((runs + 1) * 4 + run) * 2;
      let spec = false, weight = false, data = false, hidden = false, location: number | undefined;
      for (let p = pointer ? pointer + 1 : 0; pointer && p < pointer + 1 + fkp.getUint8(pointer);) {
        const sprm = fkp.getUint16(p, true), size = [1, 1, 2, 4, 2, 2, 0, 3][sprm >>> 13]!;
        assert.ok(size > 0);
        if (sprm === 0x0855) spec = fkp.getUint8(p + 2) === 1;
        if (sprm === 0x0806) data = fkp.getUint8(p + 2) === 1;
        if (sprm === 0x0802) hidden = fkp.getUint8(p + 2) === 1;
        if (sprm === 0x6a03) location = fkp.getUint32(p + 2, true);
        if (sprm === 0x0835) weight = fkp.getUint8(p + 2) === 1;
        p += 2 + size;
      }
      for (let cp = (fkp.getUint32(run * 4, true) - start) / 2; cp < (fkp.getUint32((run + 1) * 4, true) - start) / 2; cp++) {
        if (data) {
          assert.equal(text[cp], "\x01");
          assert.ok(spec && hidden && location !== undefined);
          dataRuns.push({cp, offset: location});
        } else if (spec) special.push(cp);
        if (weight) bold.push(cp);
      }
    }
  }
  assert.deepEqual(special, records.map(record => record.cp));
  // PAPX character positions must include the inserted field instructions.
  const pap = fib.getUint32(258, true), paragraphPages = (fib.getUint32(262, true) - 4) / 8;
  assert.equal(tables.getUint32(pap + paragraphPages * 4, true), end);
  return {text, plc: Buffer.from(plc).toString("hex"), records, bold, dataRuns, data: Buffer.from(streams.get("Data") ?? [])};
}

test("Word97 retains the recorded external hyperlink on Target only", () => {
  const input = document(`<w:p>${run("Alpha ")}${link()}${run(" Omega")}</w:p>`), original = input.slice();
  const actual = inspect(convert(input));
  assert.equal(actual.text, 'Alpha \x13 HYPERLINK "https://example.com/guide"\x01\x14Target\x15 Omega\r');
  assert.deepEqual(actual.records, [{cp: 6, marker: 0x13, flags: 88}, {cp: 46, marker: 0x14, flags: 255}, {cp: 53, marker: 0x15, flags: 128}]);
  assert.deepEqual(actual.dataRuns, [{cp: 45, offset: 0}]);
  assert.equal(actual.data.toString("hex"), referenceData);
  assert.deepEqual(input, original);
});

test("Word97 plain Target remains unlinked", () => {
  const actual = inspect(convert(document(`<w:p>${run("Alpha Target Omega")}</w:p>`)));
  assert.equal(actual.text, "Alpha Target Omega\r");
  assert.equal(actual.plc, "");
  assert.equal(actual.data.length, 0);
});

test("Word97 keeps one link across split styled runs and separate adjacent links", () => {
  const actual = inspect(convert(document(`<w:p>${run("😀 ")}${link(run("Tar", "<w:b/>") + run("get"))}${link(run("Next"))}${run(" After")}</w:p>`)));
  assert.equal(actual.records.length, 6);
  assert.equal(actual.text.slice(actual.records[1]!.cp + 1, actual.records[2]!.cp), "Target");
  assert.equal(actual.text.slice(actual.records[4]!.cp + 1, actual.records[5]!.cp), "Next");
  assert.equal(actual.records[0]!.cp, 3);
  assert.ok(actual.bold.includes(actual.records[1]!.cp + 1));
  assert.ok(!actual.bold.includes(actual.records[1]!.cp + 4));
  assert.deepEqual(actual.dataRuns.map(run => run.offset), [0, referenceData.length / 2]);
  assert.equal(actual.data.toString("hex"), referenceData.repeat(2));
});

test("Word97 omits empty links without changing the following hyperlink", () => {
  const actual = inspect(convert(document(`<w:p>${link("")}${link()}</w:p>`)));
  assert.equal(actual.records.length, 3);
  assert.equal(actual.data.toString("hex"), referenceData);
  assert.equal(actual.text.slice(actual.records[1]!.cp + 1, actual.records[2]!.cp), "Target");
});

test("Word97 hyperlink data preserves Unicode and field-sensitive URL characters", () => {
  const url = 'https://example.com/後?x="a"&y=\\z';
  const actual = inspect(convert(document(`<w:p>${link()}</w:p>`, url.replaceAll('&', '&amp;').replaceAll('"', '&quot;'))));
  assert.equal(new TextDecoder("utf-16le").decode(actual.data.subarray(113)), url + "\0");
  assert.ok(actual.text.includes(' HYPERLINK "https://example.com/後?x=\\"a\\"&y=\\\\z"'));
});

test("Word97 hyperlink output agrees across byte, file, sync and command routes", async () => {
  const input = document(`<w:p>${run("Alpha ")}${link()}${run(" Omega")}</w:p>`), original = input.slice(), expected = convert(input);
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

for (const mode of ["budget", "cancel", "instruction"] as const) test(`Word97 hyperlink publication stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${link()}</w:p>`, mode === "instruction" ? "https://example.com/" + "x".repeat(16384) : target), keep = encoder.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.doc", keep);
    const conversion = runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    });
    if (mode === "instruction") assert.equal((await conversion).exitCode, 1);
    else await assert.rejects(conversion);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
