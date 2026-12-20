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
const paragraph = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function input(footer?: string, header?: string) {
  return createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${paragraph("Body before")}${paragraph("Body after")}<w:sectPr>${header === undefined ? "" : '<w:headerReference w:type="default" r:id="rIdHeader"/>'}${footer === undefined ? "" : '<w:footerReference w:type="default" r:id="rIdStory"/>'}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encoder.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStory" Type="${r}/footer" Target="footer1.xml"/><Relationship Id="rIdHeader" Type="${r}/header" Target="header1.xml"/></Relationships>`),
    "word/header1.xml": encoder.encode(`<w:hdr xmlns:w="${w}">${paragraph(header ?? "Unreferenced header")}</w:hdr>`),
    "word/footer1.xml": encoder.encode(`<w:ftr xmlns:w="${w}">${paragraph(footer ?? "Unreferenced footer")}</w:ftr>`)
  });
}
function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]), result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/input.doc")!;
}

// MS-DOC FIB, CLX, Plcfsed and Plcfhdd, independently of our Word importer.
// Recorded @matbee/libreoffice-converter 2.7.2 WASM output has ccpText=23,
// ccpHdd=35 and these header/footer-relative CPs. Slot 9 is section zero's default
// (odd) footer; its final CR is a subdocument terminator, not a body paragraph.
const referencePositions = [0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 18, 18, 34, 36];
const referenceText = "\r\rRunning footer\r\rRunning footer\r\r\r\r";
function inspect(bytes: Uint8Array, header?: string) {
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), tables = new DataView(table.buffer, table.byteOffset);
  const start = fib.getUint32(24, true), end = fib.getUint32(28, true);
  const text = new TextDecoder("utf-16le").decode(word.subarray(start, end));
  const bodyCount = fib.getUint32(76, true), storyCount = fib.getUint32(84, true);
  assert.equal(fib.getUint32(80, true), 0); // No intervening footnote subdocument.
  assert.equal(text.length, bodyCount + storyCount + (storyCount ? 1 : 0));
  const clx = fib.getUint32(418, true);
  assert.equal(table[clx], 2);
  assert.equal(tables.getUint32(clx + 9, true), text.length);
  const sed = fib.getUint32(202, true);
  assert.equal(fib.getUint32(206, true), 20);
  assert.equal(tables.getUint32(sed, true), 0);
  assert.equal(tables.getUint32(sed + 4, true), text.length);
  const at = fib.getUint32(242, true), length = fib.getUint32(246, true);
  if (!storyCount) {assert.equal(length, 0); return {body: text, footer: undefined};}
  assert.equal(length, 56); // Six separator slots, six section slots, two terminal CPs.
  const section = tables.getUint32(sed + 10, true), sectionEnd = section + 2 + fib.getUint16(section, true);
  let footerMargin: number | undefined;
  for (let at = section + 2; at < sectionEnd;) {
    const sprm = fib.getUint16(at, true), size = [1, 1, 2, 4, 2, 2, 0, 3][sprm >>> 13]!;
    assert.ok(size > 0);
    if (sprm === 0xb018) footerMargin = fib.getUint16(at + 2, true); // sprmSDyaHdrBottom.
    at += 2 + size;
  }
  assert.equal(footerMargin, 720);
  const positions = Array.from({length: 14}, (_, index) => tables.getUint32(at + index * 4, true));
  assert.equal(positions[0], 0);
  assert.equal(positions[13], storyCount + 1);
  for (let index = 1; index < positions.length; index++) assert.ok(positions[index]! >= positions[index - 1]!);
  assert.equal(text.slice(bodyCount + positions[7]!, bodyCount + positions[8]!), header === undefined ? "" : header + "\r\r");
  const footer = text.slice(bodyCount + positions[9]!, bodyCount + positions[10]!);
  assert.ok(footer.endsWith("\r\r"));
  assert.equal(text.slice(-2), "\r\r");
  // CHPX/PAPX must cover both the body and the footer story.
  for (const pair of [12, 13]) {
    const offset = fib.getUint32(154 + pair * 8, true), count = (fib.getUint32(158 + pair * 8, true) - 4) / 8;
    assert.equal(tables.getUint32(offset + count * 4, true), end);
  }
  return {body: text.slice(0, bodyCount), footer: footer.slice(0, -1)};
}

test("Word97 preserves a default footer in its own section-associated subdocument", () => {
  assert.equal(referenceText.length, 36);
  assert.equal(referenceText.slice(referencePositions[9], referencePositions[10]), "Running footer\r\r");
  for (const footer of ["Running footer", "😀 Running footer", "", undefined]) {
    const source = input(footer), original = source.slice();
    assert.deepEqual(inspect(convert(source)), {body: "Body before\rBody after\r", footer: footer === undefined ? undefined : footer + "\r"});
    assert.deepEqual(source, original);
  }
});

test("Word97 keeps a default header and footer in distinct section slots", () => {
  assert.deepEqual(inspect(convert(input("Running footer", "Running header")), "Running header"), {body: "Body before\rBody after\r", footer: "Running footer\r"});
});

test("Word97 footer output agrees across byte, file, sync and command routes", async () => {
  const source = input("Running footer"), original = source.slice(), expected = convert(source);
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

for (const mode of ["budget", "cancel"] as const) test(`Word97 footer publication stays atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = input("Running footer"), keep = encoder.encode("KEEP");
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
