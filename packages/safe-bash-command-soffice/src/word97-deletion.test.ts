import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal, encoder = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function input(deleted = true, before = "Alpha ", date = "2026-01-02T03:04:00Z") {
  return createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${before}</w:t></w:r>${deleted ? `<w:del w:id="0" w:author="Reviewer" w:date="${date}"><w:r><w:delText>Target</w:delText></w:r></w:del>` : '<w:r><w:t>Target</w:t></w:r>'}<w:r><w:t xml:space="preserve"> Omega</w:t></w:r></w:p></w:body></w:document>`)});
}
function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM Word97 CHPX on Target:
// 434a18004f4a0500514a0500000801634801006468c410e1a7
// SttbfRMark: ffff02000000070055006e006b006e006f0077006e00080052006500760069006500770065007200
// Its independent DOC -> DOCX readback has w:del/w:delText Target, Reviewer,
// 2026-01-02T03:04:00Z. Check MS-DOC records without using our DOC importer.
function inspect(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), tables = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  const authors: string[] = [];
  const authorOffset = fib.getUint32(154 + 51 * 8, true), authorBytes = fib.getUint32(158 + 51 * 8, true);
  if (authorBytes) {
    assert.equal(tables.getUint16(authorOffset, true), 0xffff);
    assert.equal(tables.getUint16(authorOffset + 4, true), 0);
    let offset = authorOffset + 6;
    for (let i = 0; i < tables.getUint16(authorOffset + 2, true); i++) {
      const length = tables.getUint16(offset, true); offset += 2;
      authors.push(new TextDecoder("utf-16le").decode(table.subarray(offset, offset + length * 2))); offset += length * 2;
    }
    assert.equal(offset, authorOffset + authorBytes);
  }
  const revisions: {text: string; start: number; end: number; author: string; date: number}[] = [];
  let final = "", rejected = "";
  const bte = fib.getUint32(250, true), pages = (fib.getUint32(254, true) - 4) / 8;
  for (let page = 0; page < pages; page++) {
    const at = tables.getUint32(bte + (pages + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + at, 512), runs = fkp.getUint8(511);
    for (let run = 0; run < runs; run++) {
      const pointer = fkp.getUint8((runs + 1) * 4 + run) * 2;
      let deleted = false, author: number | undefined, date: number | undefined;
      for (let p = pointer ? pointer + 1 : 0; pointer && p < pointer + 1 + fkp.getUint8(pointer);) {
        const sprm = fkp.getUint16(p, true), size = [1, 1, 2, 4, 2, 2, 0, 3][sprm >>> 13]!;
        assert.ok(size > 0);
        if (sprm === 0x0800) deleted = fkp.getUint8(p + 2) === 1;
        if (sprm === 0x4863) author = fkp.getUint16(p + 2, true);
        if (sprm === 0x6864) date = fkp.getUint32(p + 2, true);
        assert.notEqual(sprm, 0x0837, "A tracked deletion must not become plain strikethrough");
        p += 2 + size;
      }
      const first = (fkp.getUint32(run * 4, true) - start) / 2, last = (fkp.getUint32((run + 1) * 4, true) - start) / 2;
      const value = text.slice(first, last);
      rejected += value;
      if (deleted) {
        assert.notEqual(author, undefined); assert.notEqual(date, undefined);
        assert.ok(authors[author!]);
        revisions.push({text: value, start: first, end: last, author: authors[author!]!, date: date!});
      } else {final += value; assert.equal(author, undefined); assert.equal(date, undefined);}
    }
  }
  assert.equal(rejected, text);
  return {revisions, final, rejected, authors};
}

test("Word97 retains editable deleted text and the recorded review metadata", () => {
  for (const before of ["Alpha ", "😀 Alpha "]) {
    const source = input(true, before), original = source.slice(), result = inspect(convert(source));
    assert.deepEqual(result.revisions, [{text: "Target", start: before.length, end: before.length + 6, author: "Reviewer", date: 0xa7e110c4}]);
    assert.equal(result.final, before + " Omega\r");
    assert.equal(result.rejected, before + "Target Omega\r");
    assert.deepEqual(source, original);
  }
  assert.deepEqual(inspect(convert(input(false))), {revisions: [], final: "Alpha Target Omega\r", rejected: "Alpha Target Omega\r", authors: []});
  const files = new Map([["/input.docx", input()]]);
  assert.equal(runSofficeCliSync(["--headless", "--convert-to", "txt", "/input.docx"], files).exitCode, 0);
  assert.equal(new TextDecoder().decode(files.get("/input.txt")), "Alpha  Omega\n");
});

test("Word97 deletion metadata follows formatted UTF-16 runs across character pages", () => {
  const body = Array.from({length: 90}, (_, index) => `<w:r><w:t>+ </w:t></w:r><w:del w:id="${index}" w:author="${index % 2 ? "Réviseur 😀" : "Reviewer"}" w:date="2026-01-02T04:04:59+01:00"><w:r><w:rPr><w:b/></w:rPr><w:delText xml:space="preserve"> A😀 </w:delText></w:r><w:r><w:rPr><w:i/></w:rPr><w:delText>B</w:delText></w:r></w:del>`).join("");
  const source = createStoredZipArchive({"word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const result = inspect(convert(source));
  assert.equal(result.revisions.length, 180);
  assert.deepEqual(result.authors, ["Reviewer", "Réviseur 😀"]);
  for (let index = 0; index < 90; index++) {
    const first = result.revisions[index * 2]!, last = result.revisions[index * 2 + 1]!;
    assert.equal(first.text + last.text, " A😀 B");
    assert.equal(first.date, 0xa7e110c4); assert.equal(last.date, first.date);
    assert.equal(first.author, index % 2 ? "Réviseur 😀" : "Reviewer"); assert.equal(last.author, first.author);
  }
  assert.equal(result.final, "+".repeat(90) + "\r");
  assert.equal(result.rejected, "+ A😀 B".repeat(90) + "\r");
});

test("Word97 deletion and insertion records share their author table without mixing authors", () => {
  const source = createStoredZipArchive({"word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:ins w:id="1" w:author="Writer" w:date="2026-01-02T03:04:00Z"><w:r><w:t>New</w:t></w:r></w:ins><w:del w:id="2" w:author="Reviewer" w:date="2026-01-02T03:04:00Z"><w:r><w:delText>Old</w:delText></w:r></w:del></w:p></w:body></w:document>')});
  const result = inspect(convert(source));
  assert.deepEqual(result.authors.sort(), ["Reviewer", "Writer"]);
  assert.deepEqual(result.revisions, [{text: "Old", start: 3, end: 6, author: "Reviewer", date: 0xa7e110c4}]);
  assert.equal(result.final, "New\r");
  assert.equal(result.rejected, "NewOld\r");
});

test("Word97 deletion agrees across byte, file, sync and command routes", async () => {
  const source = input(), original = source.slice(), expected = convert(source), files = new Map([["/input.docx", source]]);
  assert.equal((await runSofficeCli(args, files)).exitCode, 0);
  assert.deepEqual(files.get("/input.doc"), expected);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...io})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...io})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel", "invalid date"] as const) test(`Word97 deletion publication stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(true, "Alpha ", mode === "invalid date" ? "invalid" : "2026-01-02T03:04:00Z"), keep = encoder.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    const action = runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    });
    if (mode === "invalid date") assert.notEqual((await action).exitCode, 0);
    else await assert.rejects(action);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
