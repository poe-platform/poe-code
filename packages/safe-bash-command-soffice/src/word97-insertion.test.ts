import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal, encoder = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
function input(tracked = true, before = "Alpha ", date = "2026-01-02T03:04:00Z") {
  return createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">${before}</w:t></w:r>${tracked ? `<w:ins w:id="9" w:author="Reviewer" w:date="${date}">` : ""}<w:r><w:t>Tar</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>get</w:t></w:r>${tracked ? "</w:ins>" : ""}<w:r><w:t xml:space="preserve"> Omega</w:t></w:r></w:p></w:body></w:document>`)
  });
}
function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// Independent @matbee/libreoffice-converter 2.7.2 WASM records for
// Alpha Target Omega: CP 6..12 has 010801 04480100 0568c410e1a7.
// SttbfRMark names index 1 as Reviewer (index 0 is Unknown).
// Its DOC -> DOCX reread retains w:ins over exactly Target, author Reviewer,
// date 2026-01-02T03:04:00Z. Decode MS-DOC records independently of our importer.
function inspect(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), tables = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  const authors: string[] = [], at = fib.getUint32(154 + 51 * 8, true), length = fib.getUint32(158 + 51 * 8, true);
  if (length) {
    assert.equal(tables.getUint16(at, true), 0xffff);
    assert.equal(tables.getUint16(at + 4, true), 0);
    let offset = at + 6;
    for (let i = 0; i < tables.getUint16(at + 2, true); i++) {
      const size = tables.getUint16(offset, true) * 2;
      authors.push(new TextDecoder("utf-16le").decode(table.subarray(offset + 2, offset + 2 + size)));
      offset += 2 + size;
    }
    assert.equal(offset, at + length);
  }
  const revisions: {start: number; end: number; author: string; date: number}[] = [], bold: string[] = [];
  const bte = fib.getUint32(250, true), pages = (fib.getUint32(254, true) - 4) / 8;
  for (let page = 0; page < pages; page++) {
    const at = tables.getUint32(bte + (pages + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + at, 512), runs = fkp.getUint8(511);
    for (let run = 0; run < runs; run++) {
      const pointer = fkp.getUint8((runs + 1) * 4 + run) * 2, properties = new Map<number, number>();
      for (let p = pointer ? pointer + 1 : 0; pointer && p < pointer + 1 + fkp.getUint8(pointer);) {
        const sprm = fkp.getUint16(p, true), size = [1, 1, 2, 4, 2, 2, 0, 3][sprm >>> 13]!;
        assert.ok(size > 0);
        properties.set(sprm, size === 1 ? fkp.getUint8(p + 2) : size === 2 ? fkp.getUint16(p + 2, true) : fkp.getUint32(p + 2, true));
        p += 2 + size;
      }
      const first = (fkp.getUint32(run * 4, true) - start) / 2, last = (fkp.getUint32((run + 1) * 4, true) - start) / 2;
      if (properties.get(0x0835)) bold.push(text.slice(first, last));
      if (properties.get(0x0801)) {
        const author = authors[properties.get(0x4804)!];
        assert.equal(typeof author, "string");
        assert.equal(properties.get(0x6805), 0xa7e110c4); // Recorded minute-resolution DTTM.
        revisions.push({start: first, end: last, author: author!, date: properties.get(0x6805)!});
      } else {
        assert.equal(properties.has(0x4804), false);
        assert.equal(properties.has(0x6805), false);
      }
    }
  }
  return {text, revisions, authors, bold};
}

test("Word97 preserves tracked insertion boundaries and recorded author/date across formatted runs", () => {
  for (const before of ["Alpha ", "😀 Alpha "]) {
    const source = input(true, before), original = source.slice(), result = inspect(convert(source));
    assert.equal(result.text, before + "Target Omega\r");
    assert.deepEqual(result.bold, ["get"]);
    assert.deepEqual(result.revisions, [
      {start: before.length, end: before.length + 3, author: "Reviewer", date: 0xa7e110c4},
      {start: before.length + 3, end: before.length + 6, author: "Reviewer", date: 0xa7e110c4}
    ]);
    // Independent revision records leave an editor able to accept or reject.
    let rejected = result.text;
    for (const revision of [...result.revisions].reverse()) rejected = rejected.slice(0, revision.start) + rejected.slice(revision.end);
    assert.equal(rejected, before + " Omega\r");
    assert.deepEqual(source, original);
  }
  const plain = inspect(convert(input(false)));
  assert.equal(plain.text, "Alpha Target Omega\r");
  assert.deepEqual(plain.revisions, []);
  assert.deepEqual(plain.authors, []);
});

test("Word97 insertions agree across byte, file, sync and command routes", async () => {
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

for (const mode of ["budget", "cancel", "invalid date"] as const) test(`Word97 insertion publication stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(true, "Alpha ", mode === "invalid date" ? "not-a-date" : undefined), keep = encoder.encode("KEEP");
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
