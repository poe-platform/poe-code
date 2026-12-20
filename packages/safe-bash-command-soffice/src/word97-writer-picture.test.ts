import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {defaultSsconvertLimits} from "@poe-code/spreadsheet-engine";
import {readCfb} from "@poe-code/spreadsheet-format-xls/biff-binary";
import {decodePngImage} from "@poe-code/image-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {writeWord97} from "./word97-writer.js";
import {word97Picture} from "./word97-picture.js";

const signal = new AbortController().signal, encode = (text: string) => new TextEncoder().encode(text);
const input = new Uint8Array(readFileSync(new URL("./fixtures/word97-picture/input.docx", import.meta.url)));
const parts = readZipArchiveEntries(input), png = parts.get("word/media/picture.png")!;
const args = ["--headless", "--convert-to", "doc", "/input.docx"];
// Recorded LibreOffice WASM 2.7.2 DOC, independently reopened as DOCX/PDF:
// one 16x16 PNG, RGB SHA-256 below, 23.9x23.9pt, between Before and After.
const reference = new Uint8Array(readFileSync(new URL("./fixtures/word97-picture/reference.doc", import.meta.url)));
function inspect(bytes: Uint8Array) {
  assert.deepEqual([...bytes.subarray(0, 8)], [208, 207, 17, 224, 161, 177, 26, 225]);
  const streams = readCfb(bytes, {signal, limits: defaultSsconvertLimits});
  const word = streams.get("WordDocument")!, table = streams.get("1Table")!;
  const fib = new DataView(word.buffer, word.byteOffset), index = new DataView(table.buffer, table.byteOffset);
  assert.equal(fib.getUint16(0, true), 0xa5ec);
  const offset = fib.getUint32(250, true), count = (fib.getUint32(254, true) - 4) / 8;
  const pictures: {textOffset: number; width: number; height: number; png: Uint8Array}[] = [];
  let text = "";
  for (let page = 0; page < count; page++) {
    const at = index.getUint32(offset + (count + 1) * 4 + page * 4, true) * 512;
    const fkp = new DataView(word.buffer, word.byteOffset + at, 512), runs = fkp.getUint8(511);
    for (let run = 0; run < runs; run++) {
      const start = fkp.getUint32(run * 4, true), end = fkp.getUint32(run * 4 + 4, true);
      const value = new TextDecoder("utf-16le").decode(word.subarray(start, end));
      const pointer = fkp.getUint8((runs + 1) * 4 + run) * 2;
      let special = false, location: number | undefined;
      for (let pos = pointer + 1; pointer && pos < pointer + 1 + fkp.getUint8(pointer);) {
        const code = fkp.getUint16(pos, true), length = [1, 1, 2, 4, 2, 2, 0, 3][code >>> 13]!;
        assert.ok(length > 0);
        if (code === 0x0855) special = fkp.getUint8(pos + 2) === 1;
        if (code === 0x6a03) location = fkp.getUint32(pos + 2, true);
        pos += 2 + length;
      }
      if (value.includes("\x01")) {
        assert.equal(value, "\x01"); assert.equal(special, true); assert.notEqual(location, undefined);
        const data = streams.get("Data")!, pic = new DataView(data.buffer, data.byteOffset + location!);
        const length = pic.getUint32(0, true), header = pic.getUint16(4, true);
        assert.ok(location! + length <= data.length); assert.equal(header, 68); assert.equal(pic.getUint16(6, true), 100);
        const width = pic.getInt16(28, true) * pic.getUint16(32, true) / 20000;
        const height = pic.getInt16(30, true) * pic.getUint16(34, true) / 20000;
        assert.equal(pic.getUint16(header, true) & 15, 15); assert.equal(pic.getUint16(header + 2, true), 0xf004);
        const shapeEnd = header + 8 + pic.getUint32(header + 4, true);
        let pictureIndex: number | undefined;
        for (let pos = header + 8; pos < shapeEnd;) {
          const kind = pic.getUint16(pos + 2, true), size = pic.getUint32(pos + 4, true);
          if (kind === 0xf00b) for (let prop = pos + 8; prop < pos + 8 + size; prop += 6)
            if (pic.getUint16(prop, true) === 0x4104) pictureIndex = pic.getUint32(prop + 2, true);
          pos += 8 + size;
        }
        assert.equal(pictureIndex, 1);
        assert.equal(pic.getUint16(shapeEnd + 2, true), 0xf007); // OfficeArtFBSE.
        assert.equal(pic.getUint8(shapeEnd + 8), 6); // PNG on Windows and Mac.
        assert.equal(pic.getUint8(shapeEnd + 9), 6);
        assert.equal(pic.getUint32(shapeEnd + 32, true), 1); // cRef.
        const blip = shapeEnd + 44;
        assert.equal(pic.getUint16(blip, true), 0x6e00); assert.equal(pic.getUint16(blip + 2, true), 0xf01e);
        const blipLength = pic.getUint32(blip + 4, true);
        assert.equal(blip + 8 + blipLength, length);
        assert.equal(pic.getUint32(shapeEnd + 28, true), 8 + blipLength);
        assert.equal(pic.getUint8(blip + 24), 255);
        const bytes = data.subarray(location! + blip + 25, location! + length);
        pictures.push({textOffset: text.length, width, height, png: bytes});
      } else {assert.equal(special, false); assert.equal(location, undefined);}
      text += value;
    }
  }
  return {text, pictures};
}

test("Word97 inline PNG matches recorded editable picture storage, pixels, size and text order", () => {
  const expected = inspect(reference), files = new Map([["/input.docx", input]]), original = input.slice();
  const result = runSofficeCliSync(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const actual = inspect(files.get("/input.doc")!);
  assert.equal(actual.text, "Before \x01 After\r"); assert.equal(actual.text, expected.text + "\r");
  assert.equal(actual.pictures.length, 1);
  const picture = actual.pictures[0]!;
  assert.equal(picture.textOffset, expected.pictures[0]!.textOffset);
  assert.ok(Math.abs(picture.width - 24) <= 0.1); assert.ok(Math.abs(picture.height - 24) <= 0.1);
  assert.deepEqual(picture.png, png);
  for (const item of [picture, expected.pictures[0]!]) {
    const decoded = decodePngImage(item.png);
    assert.equal(decoded.width, 16); assert.equal(decoded.height, 16);
    assert.equal(createHash("sha256").update(decoded.data.filter((_, i) => i % 4 !== 3)).digest("hex"), "3dc16bbea00360d63296ecc055773519d2f9e97b325363b8ecfd12a5e897f365");
  }
  assert.deepEqual(input, original);
  const plain = inspect(writeWord97([{kind: "paragraph", text: "Before After"}], signal));
  assert.deepEqual(plain, {text: "Before After\r", pictures: []});
});

test("Word97 picture offsets survive multiple formatting pages and UTF-16 text", () => {
  const blocks = Array.from({length: 80}, (_, index) => ({kind: "paragraph" as const, text: "😀\r\n\ufffc後", styles: [
    {start: 4, end: 5, bold: false, italic: false, image: {bytes: png, width: 24 + index, height: 24}}
  ]}));
  const actual = inspect(writeWord97(blocks, signal));
  assert.equal(actual.text, "😀\v\x01後\r".repeat(80));
  assert.equal(actual.pictures.length, 80);
  for (const [index, picture] of actual.pictures.entries()) {
    assert.equal(picture.textOffset, index * 6 + 3); assert.equal(picture.width, 24 + index);
    assert.deepEqual(picture.png, png);
  }
});

test("Word97 picture allocation is bounded and abortable before copying", () => {
  const image = {bytes: png, width: 24, height: 24};
  const size = word97Picture(image, 1, defaultSsconvertLimits.outputBytes, signal).length;
  assert.throws(() => word97Picture(image, 1, size - 1, signal), /output bytes limit/);
  const controller = new AbortController(); controller.abort();
  assert.throws(() => word97Picture(image, 1, size, controller.signal), {name: "AbortError"});
  for (const width of [0, NaN, Infinity, 32768 / 20])
    assert.throws(() => word97Picture({...image, width}, 1, size, signal), /dimensions/);
});

test("Word97 picture command, file, asynchronous and synchronous exports agree", async () => {
  const files = new Map([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const expected = files.get("/input.doc")!;
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeCli(args, files)).exitCode, 0); assert.deepEqual(files.get("/input.doc"), expected);
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.equal((await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal, stdin: toByteSource(""), ...createCommandArguments(args), ...sinks})).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.doc"), expected);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["budget", "cancel", "invalid PNG", "missing PNG", "rotation", "crop", "anchor", "external", "table"] as const)
  test(`Word97 picture export fails atomically on ${mode}`, async () => {
    const modified = new Map(parts), xml = new TextDecoder().decode(parts.get("word/document.xml")!);
    if (mode === "invalid PNG") modified.set("word/media/picture.png", png.subarray(0, 40));
    if (mode === "missing PNG") modified.delete("word/media/picture.png");
    if (mode === "rotation") modified.set("word/document.xml", encode(xml.replace("<a:xfrm>", '<a:xfrm rot="5400000">')));
    if (mode === "crop") modified.set("word/document.xml", encode(xml.replace("<a:stretch>", '<a:srcRect l="10000"/><a:stretch>')));
    if (mode === "anchor") modified.set("word/document.xml", encode(xml.replaceAll("wp:inline", "wp:anchor")));
    if (mode === "external") modified.set("word/_rels/document.xml.rels", encode(new TextDecoder().decode(parts.get("word/_rels/document.xml.rels")!).replace('Target="media/picture.png"', 'Target="media/picture.png" TargetMode="External"')));
    if (mode === "table") modified.set("word/document.xml", encode(xml.replace("<w:p>", "<w:tbl><w:tr><w:tc><w:p>").replace("</w:p>", "</w:p></w:tc></w:tr></w:tbl>")));
    const source = createStoredZipArchive(Object.fromEntries(modified)), original = source.slice(), keep = encode("KEEP");
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    try {
      await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.doc", keep);
      const promise = runSofficeFileCli(args, {
        filesystem: mode === "cancel" ? {...fs, async publish(...values) {controller.abort(); return fs.publish!(...values);}} : fs,
        signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
        stdout: {async write() {assert.fail("No success output");}}, stderr: {async write() {}}
      });
      if (mode === "budget" || mode === "cancel") await assert.rejects(promise);
      else assert.equal((await promise).exitCode, 1);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(await readFuseFile(fs, "/input.doc"), keep);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.doc", "input.docx"]);
    } finally {await fs.destroy();}
  });
