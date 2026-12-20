import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const signal = new AbortController().signal, encoder = new TextEncoder();
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
function input(note = true, before = "Body before") {
  return createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>${before}</w:t></w:r>${note ? '<w:r><w:endnoteReference w:id="1"/></w:r>' : ""}</w:p><w:p><w:r><w:t>Body after</w:t></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encoder.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="notes" Type="${r}/endnotes" Target="endnotes.xml"/></Relationships>`),
    "word/endnotes.xml": encoder.encode(`<w:endnotes xmlns:w="${w}"><w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote><w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r><w:r><w:t xml:space="preserve"> Note payload endnote</w:t></w:r></w:p></w:endnote></w:endnotes>`)
  });
}
function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM Word97 export:
// ccpText=24, ccpEdn=24; CLX text is body + note + two final CRs.
// PlcfendRef: CP 11, terminal CP 49, automatic note descriptor 1.
// PlcfendTxt: relative CPs 0, 23, 24 (last is the story terminator).
// Its DOC -> DOCX reread retains endnoteReference id=1 and the note payload.
function inspect(bytes: Uint8Array) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), tables = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  const bodyCount = fib.getUint32(76, true), noteCount = fib.getUint32(96, true);
  assert.equal(fib.getUint32(80, true), 0);
  assert.equal(fib.getUint32(84, true), 0);
  assert.equal(text.length, bodyCount + noteCount + (noteCount ? 1 : 0));
  const clx = fib.getUint32(418, true);
  assert.equal(table[clx], 2);
  assert.equal(tables.getUint32(clx + 9, true), text.length);
  const ref = fib.getUint32(522, true), refLength = fib.getUint32(526, true);
  const txt = fib.getUint32(530, true), txtLength = fib.getUint32(534, true);
  if (!noteCount) {assert.equal(refLength, 0); assert.equal(txtLength, 0); return {body: text, note: undefined, anchor: undefined};}
  assert.equal(refLength, 10);
  assert.equal(txtLength, 12);
  assert.equal(tables.getUint32(ref + 4, true), text.length);
  assert.equal(tables.getUint16(ref + 8, true), 1);
  const anchor = tables.getUint32(ref, true);
  assert.equal(text[anchor], "\x02");
  assert.deepEqual([0, 4, 8].map(offset => tables.getUint32(txt + offset, true)), [0, noteCount - 1, noteCount]);
  assert.equal(text.slice(-3), "\r\r\r");
  const dop = fib.getUint32(402, true);
  assert.equal(tables.getUint16(dop + 52, true) >>> 2, 1); // Start at one.
  assert.equal(tables.getUint16(dop + 54, true) >>> 6 & 15, 2); // Lower Roman.
  // Both automatic markers must carry sprmCFSpec; normal text must not.
  const special: number[] = [];
  const bte = fib.getUint32(250, true), pages = (fib.getUint32(254, true) - 4) / 8;
  for (let page = 0; page < pages; page++) {
    const at = tables.getUint32(bte + (pages + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + at, 512), runs = fkp.getUint8(511);
    for (let run = 0; run < runs; run++) {
      const pointer = fkp.getUint8((runs + 1) * 4 + run) * 2;
      for (let p = pointer ? pointer + 1 : 0; pointer && p < pointer + 1 + fkp.getUint8(pointer);) {
        const sprm = fkp.getUint16(p, true), size = [1, 1, 2, 4, 2, 2, 0, 3][sprm >>> 13]!;
        assert.ok(size > 0);
        if (sprm === 0x0855 && fkp.getUint8(p + 2) === 1)
          for (let cp = (fkp.getUint32(run * 4, true) - start) / 2; cp < (fkp.getUint32((run + 1) * 4, true) - start) / 2; cp++) special.push(cp);
        p += 2 + size;
      }
    }
  }
  assert.deepEqual(special, [anchor, bodyCount]);
  for (const pair of [12, 13]) {
    const offset = fib.getUint32(154 + pair * 8, true), count = (fib.getUint32(158 + pair * 8, true) - 4) / 8;
    assert.equal(tables.getUint32(offset + count * 4, true), end);
  }
  return {body: text.slice(0, bodyCount), note: text.slice(bodyCount, bodyCount + noteCount - 1), anchor};
}

test("Word97 retains an editable endnote and automatic anchor matching recorded WASM records", () => {
  for (const before of ["Body before", "😀 Body before"]) {
    const source = input(true, before), original = source.slice();
    assert.deepEqual(inspect(convert(source)), {body: before + "\x02\rBody after\r", note: "\x02 Note payload endnote\r", anchor: before.length});
    assert.deepEqual(source, original);
  }
  assert.deepEqual(inspect(convert(input(false))), {body: "Body before\rBody after\r", note: undefined, anchor: undefined});
});

test("Word97 endnote output agrees across byte, file, sync and command routes", async () => {
  const source = input(), original = source.slice(), expected = convert(source);
  const files = new Map([["/input.docx", source]]);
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
    assert.deepEqual(source, original);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel"] as const) test(`Word97 endnote publication stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input(), keep = encoder.encode("KEEP");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
    await assert.rejects(runSofficeFileCli(args, {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
  } finally {await fs.destroy();}
});
