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
const run = (text: string) => `<w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
function input(note = true) {
  return createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="${w}"><w:body><w:p>${run("Body before")}${note ? '<w:r><w:footnoteReference w:id="1"/></w:r>' : ""}</w:p><w:p>${run("Body after")}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encoder.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStory" Type="${r}/footnotes" Target="footnotes.xml"/></Relationships>`),
    "word/footnotes.xml": encoder.encode(`<w:footnotes xmlns:w="${w}"><w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>${run(" Note payload footnote")}</w:p></w:footnote></w:footnotes>`)
  });
}
function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// Independently read MS-DOC FIB, PlcffndRef, PlcffndTxt, CLX and CHPX.
// Recorded LibreOffice WASM (@matbee/libreoffice-converter 2.7.2) exports
// the same body and note with ccpText=24, ccpFtn=25, anchor CP=11,
// reference sentinel=50, FRD.nAuto=1 and note-relative CPs [0, 24, 25].
function inspect(bytes: Uint8Array, hasNote: boolean) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), tables = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  const bodyCount = fib.getUint32(76, true), noteCount = fib.getUint32(80, true);
  assert.equal(bodyCount, hasNote ? 24 : 23);
  assert.equal(noteCount, hasNote ? 25 : 0);
  assert.equal(fib.getUint32(84, true), 0);
  assert.equal(text.slice(0, bodyCount), hasNote ? "Body before\x02\rBody after\r" : "Body before\rBody after\r");
  assert.equal(text.slice(bodyCount), hasNote ? "\x02 Note payload footnote\r\r\r" : "");
  assert.equal(text.length, bodyCount + noteCount + Number(hasNote));
  const clx = fib.getUint32(418, true);
  assert.equal(tables.getUint32(clx + 9, true), text.length);
  assert.equal(fib.getUint32(174, true), hasNote ? 10 : 0);
  assert.equal(fib.getUint32(182, true), hasNote ? 12 : 0);
  if (!hasNote) return;
  const refs = fib.getUint32(170, true), notes = fib.getUint32(178, true);
  assert.equal(tables.getUint32(refs, true), 11);
  assert.equal(tables.getUint32(refs + 4, true), 50);
  assert.equal(tables.getUint16(refs + 8, true), 1);
  assert.deepEqual([0, 4, 8].map(at => tables.getUint32(notes + at, true)), [0, 24, 25]);
  const dop = fib.getUint32(402, true);
  assert.equal(tables.getUint16(dop + 2, true) >>> 2, 1); // nFtn: first automatic number.
  assert.equal(table[dop]! >>> 5 & 3, 1); // fpc: bottom of page.
  // Both automatic reference characters must carry sprmCFSpec.
  const bte = fib.getUint32(250, true), count = (fib.getUint32(254, true) - 4) / 8;
  for (const cp of [11, bodyCount]) {
    const fc = start + cp * 2;
    let found = false;
    for (let page = 0; page < count; page++) {
      const pn = tables.getUint32(bte + (count + 1) * 4 + page * 4, true) * 512;
      const runs = word[pn + 511]!;
      for (let run = 0; run < runs; run++) {
        if (fc < fib.getUint32(pn + run * 4, true) || fc >= fib.getUint32(pn + (run + 1) * 4, true)) continue;
        const property = pn + word[pn + (runs + 1) * 4 + run]! * 2;
        const bytes = word.subarray(property + 1, property + 1 + word[property]!);
        found = bytes.some((byte, index) => byte === 0x55 && bytes[index + 1] === 0x08 && bytes[index + 2] === 1);
      }
    }
    assert.ok(found, `Automatic note reference at CP ${cp} must be special`);
  }
  for (const pair of [12, 13]) {
    const offset = fib.getUint32(154 + pair * 8, true), count = (fib.getUint32(158 + pair * 8, true) - 4) / 8;
    assert.equal(tables.getUint32(offset + count * 4, true), end);
  }
}

test("Word97 retains a basic editable footnote and its exact body anchor", () => {
  for (const hasNote of [true, false]) {
    const source = input(hasNote), original = source.slice();
    inspect(convert(source), hasNote);
    assert.deepEqual(source, original);
  }
});

test("Word97 footnotes agree across byte, file, sync and command routes", async () => {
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

for (const mode of ["budget", "cancel"] as const) test(`Word97 footnote publication stays atomic on ${mode}`, async () => {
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
