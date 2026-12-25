import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";
import { acceptsMimeType, sniffMimeType } from "./index.js";

function entry(name: string, payload: Uint8Array = Buffer.alloc(0), extra: Uint8Array = Buffer.alloc(0)): Buffer {
  const filename = Buffer.from(name);
  const header = Buffer.alloc(30);
  header.writeUInt32LE(0x04034b50);
  header.writeUInt32LE(payload.length, 18);
  header.writeUInt32LE(payload.length, 22);
  header.writeUInt16LE(filename.length, 26);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, filename, extra, payload]);
}

for (const [part, application, subtype] of [
  ["xl/workbook.xml", "Excel", "spreadsheetml.sheet"],
  ["word/document.xml", "Word", "wordprocessingml.document"],
  ["ppt/presentation.xml", "PowerPoint", "presentationml.presentation"],
] as const) {
  test(`Office ZIP entry names identify ${application} without inflating contents`, () => {
    const first = entry("[Content_Types].xml", Buffer.alloc(600), Buffer.alloc(20));
    const bytes = Buffer.concat([first, entry(part, Buffer.from("<document/>"))]);
    const mime = `application/vnd.openxmlformats-officedocument.${subtype}`;
    for (const sample of [bytes, bytes.subarray(0, first.length + 30 + part.length)]) {
      assert.deepEqual(classify(sample, false), {
        description: `Microsoft ${application} 2007+`, mime, encoding: "binary",
      });
      assert.equal(sniffMimeType("upload.zip", sample), mime);
    }
    assert.equal(classify(Buffer.concat([entry("xl/notes.txt"), entry(part)]), true).mime, mime);
    // Openpyxl places document properties before the Office parts.
    assert.equal(classify(Buffer.concat([entry("docProps/app.xml"), entry(part)]), true).mime, mime);
    assert.deepEqual(classify(Buffer.concat([entry("x".repeat(128)), entry(part)]), true), {
      description: `Microsoft ${application} 2007+`, mime, encoding: "binary",
    });
  });
}

test("ZIP filenames with impossible Office marker lengths are not sliced or decoded", t => {
  const entries = [0, 1, 14, 16, 18, 19, 21, 128, 8192].map(length => entry("x".repeat(length), Buffer.of(0)));
  const bytes = new Uint8Array(Buffer.concat(entries));
  const names = new Map<number, number>();
  let offset = 0;
  for (const member of entries) {
    names.set(offset + 30, offset + member.length - 1);
    offset += member.length;
  }
  const slices = t.mock.method(bytes, "subarray");
  const conversions = t.mock.method(String, "fromCharCode");
  assert.deepEqual(classify(bytes, true), {
    description: "Zip archive data", mime: "application/zip", encoding: "binary",
  });
  assert.equal(slices.mock.calls.filter(({ arguments: [start, end] }) =>
    names.has(start!) && names.get(start!) === end).length, 0);
  assert.equal(conversions.mock.calls.filter(call => call.arguments.length === 8192).length, 0);
});

test("ZIP payloads and misleading extensions do not identify Office documents", () => {
  for (const bytes of [
    entry("readme.txt", Buffer.from("xl/workbook.xml word/document.xml ppt/presentation.xml")),
    entry("readme.txt", entry("xl/workbook.xml")),
    entry("backup/xl/workbook.xml"),
    entry("xl-not-a-workbook.xml"),
    entry("xl/workbook.xmL"),
    entry("word/document.xmL"),
    entry("ppt/presentation.xmL"),
    entry("é".repeat(10)),
    ...["xl/", "word/", "ppt/"].flatMap(directory => [
      entry(directory), entry(`${directory}notes.txt`),
    ]),
    ...["xl/workbook.xml", "word/document.xml", "ppt/presentation.xml"].flatMap(part => [
      entry(`${part}.bak`), entry(`${part}/`), entry(`${part}\0`),
    ]),
  ]) {
    assert.equal(classify(bytes, true).mime, "application/zip");
    assert.equal(sniffMimeType("book.xlsx", bytes), "application/zip");
    assert.equal(acceptsMimeType([
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ], sniffMimeType("book.xlsx", bytes)), false);
  }
});

for (const zip64 of [false, true]) {
  for (const descriptor of ["none", "signed", "unsigned"] as const) {
    test(`Office entries after ZIP64=${zip64}, descriptor=${descriptor}`, () => {
      // ZIP APPNOTE: local ZIP64 sizes live in extra field 0x0001;
      // bit 3 moves CRC and sizes into the trailing data descriptor.
      const payload = Buffer.concat([Buffer.from("not a header: PK"), entry("xl/decoy.xml")]);
      const extra = Buffer.alloc(zip64 ? 20 : 0);
      if (zip64) {
        extra.writeUInt16LE(1); extra.writeUInt16LE(16, 2);
        extra.writeBigUInt64LE(BigInt(payload.length), 4);
        extra.writeBigUInt64LE(BigInt(payload.length), 12);
      }
      const first = entry("[Content_Types].xml", payload, extra);
      if (zip64) { first.writeUInt32LE(0xffffffff, 18); first.writeUInt32LE(0xffffffff, 22); }
      const tail = Buffer.alloc(descriptor === "none" ? 0 : (zip64 ? 20 : 12) + (descriptor === "signed" ? 4 : 0));
      if (descriptor !== "none") {
        first.writeUInt16LE(8, 6);
        if (!zip64) { first.writeUInt32LE(0, 18); first.writeUInt32LE(0, 22); }
        const start = descriptor === "signed" ? 4 : 0;
        if (start) tail.writeUInt32LE(0x08074b50);
        if (zip64) {
          tail.writeBigUInt64LE(BigInt(payload.length), start + 4);
          tail.writeBigUInt64LE(BigInt(payload.length), start + 12);
        } else {
          tail.writeUInt32LE(payload.length, start + 4);
          tail.writeUInt32LE(payload.length, start + 8);
        }
      }
      const prefix = Buffer.concat([first, tail]);
      for (const [part, mime] of [
        ["word/document.xml", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
        ["xl/workbook.xml", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
        ["ppt/presentation.xml", "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
        ["readme.txt", "application/zip"],
      ] as const) {
        const bytes = Buffer.concat([prefix, entry(part)]);
        assert.equal(classify(bytes, false).mime, mime);
        assert.equal(sniffMimeType("upload.zip", bytes), mime);
      }
      for (let end = first.length; end < prefix.length; end++) {
        assert.equal(classify(prefix.subarray(0, end), false).mime, "application/zip");
      }
    });
  }
}

test("ZIP64 compressed-only sizes skip unrelated extra fields and reject oversized or truncated sizes", () => {
  const extra = Buffer.alloc(16);
  extra.writeUInt16LE(0xcafe);
  extra.writeUInt16LE(1, 4); extra.writeUInt16LE(8, 6);
  extra.writeBigUInt64LE(3n, 8);
  const first = entry("readme.txt", Buffer.from("abc"), extra);
  first.writeUInt32LE(0xffffffff, 18);
  assert.equal(classify(Buffer.concat([first, entry("word/document.xml")]), false).description, "Microsoft Word 2007+");
  for (const value of [4n, 0xffffffffffffffffn]) {
    first.writeBigUInt64LE(value, 30 + "readme.txt".length + 8);
    assert.equal(classify(Buffer.concat([first, entry("word/document.xml")]), false).mime, "application/zip");
  }
  first.writeUInt16LE(7, 30 + "readme.txt".length + 6);
  assert.equal(classify(Buffer.concat([first, entry("word/document.xml")]), false).mime, "application/zip");
});

test("incomplete and unsupported ZIP headers safely retain the generic ZIP type", () => {
  const bytes = entry("xl/workbook.xml");
  for (let length = 30; length < bytes.length; length++) {
    assert.equal(classify(bytes.subarray(0, length), false).mime, "application/zip");
  }
  for (const [offset, value] of [[6, 8], [18, 0xffffffff], [26, 0xffff], [28, 0xffff]] as const) {
    const first = entry("[Content_Types].xml");
    if (offset === 18) first.writeUInt32LE(value, offset);
    else first.writeUInt16LE(value, offset);
    assert.equal(classify(Buffer.concat([first, bytes]), true).mime, "application/zip");
  }
});
