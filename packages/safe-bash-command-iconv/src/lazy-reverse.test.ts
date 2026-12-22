import assert from "node:assert/strict";
import test from "node:test";
import * as tables from "./encoding-tables.js";
import * as extended from "./extended-tables.js";
import type { Encoding } from "./options.js";

test("imports, decoding and direct encodings do not scan reverse tables; legacy encoders cache first use", async (t) => {
  const reads = new Map<string, number>();
  for (const table of [...Object.values(tables), ...Object.values(extended)]) {
    if (typeof table === "string") reads.set(table, 0);
  }
  const charCodeAt = String.prototype.charCodeAt;
  t.mock.method(String.prototype, "charCodeAt", function (this: string, index: number) {
    if (reads.has(this)) reads.set(this, reads.get(this)! + 1);
    return charCodeAt.call(this, index);
  });
  await import("./index.js");
  const { encode, decode } = await import("./codec.js");
  assert.ok([...reads.values()].every(count => count === 0), "root import must not scan any encoding table");

  const encodings: Encoding[] = ["ascii", "latin1", "utf8", "utf16", "utf32", "windows1252", "latin2", "latin9", "sjis", "eucjp", "gbk", "gb18030", "big5", "euckr", "cp1251", "koi8r", "iso2022jp"];
  for (const encoding of encodings) {
    assert.equal(encode(0, encoding)?.[0], 0, `${encoding} NUL`);
    assert.equal(encode(65, encoding)?.[0], 65, `${encoding} ASCII`);
  }
  assert.deepEqual(encode(0x1f600, "utf8"), [0xf0, 0x9f, 0x98, 0x80]);
  assert.deepEqual(encode(0x65e5, "utf7"), [0x2b, 0x5a, 0x65]);
  assert.ok([...reads.values()].every(count => count === 0), "direct encodings must not scan tables");

  const fixtures: readonly [Encoding, string, number, readonly number[]][] = [
    ["windows1252", tables.windows1252, 0x20ac, [0x80]],
    ["latin2", tables.latin2, 0x141, [0xa3]],
    ["latin9", tables.latin9, 0x20ac, [0xa4]],
    ["sjis", tables.jis0208, 0x65e5, [0x93, 0xfa]],
    ["eucjp", tables.jis0212, 0x4e02, [0x8f, 0xb0, 0xa1]],
    ["gbk", extended.gbk, 0x4e2d, [0xd6, 0xd0]],
    ["gb18030", extended.gb18030, 0x4e2d, [0xd6, 0xd0]],
    ["big5", extended.big5, 0x4e2d, [0xa4, 0xa4]],
    ["euckr", extended.euckr, 0xac00, [0xb0, 0xa1]],
    ["cp1251", extended.cp1251, 0x42f, [0xdf]],
  ];
  for (const [encoding, , value, bytes] of fixtures) {
    const before = [...reads.values()].reduce((a, b) => a + b, 0);
    assert.deepEqual(decode(Uint8Array.from(bytes), 0, encoding, false), { count: bytes.length, value });
    assert.equal([...reads.values()].reduce((a, b) => a + b, 0), before + 1, "decoding reads only the selected entry");
  }
  for (const [encoding, table, value, bytes] of fixtures) {
    const before = new Map(reads);
    assert.deepEqual(encode(value, encoding), bytes);
    for (const [candidate, count] of reads) {
      assert.equal(count - before.get(candidate)!, candidate === table ? table.length : 0, `${encoding} scans only its table`);
    }
    const initialized = new Map(reads);
    assert.deepEqual(encode(value, encoding), bytes);
    assert.deepEqual(encode(0x1f600, encoding), encoding === "gb18030" ? [0x94, 0x39, 0xfc, 0x36] : undefined);
    // GB18030 can encode supplementary Unicode without a table entry.
    assert.deepEqual(reads, initialized, `${encoding} reuses the reverse index`);
  }
  const initialized = new Map(reads);
  assert.deepEqual(encode(0x65e5, "iso2022jp"), [0x1b, 0x24, 0x42, 0x46, 0x7c]);
  assert.deepEqual(encode(0x5341, "big5"), [0xa4, 0x51]);
  assert.deepEqual(encode(0x5345, "big5"), [0xa4, 0xca]);
  assert.deepEqual(reads, initialized, "ISO-2022-JP shares JIS0208 and Big5 preserves preferred duplicate mappings");
});
