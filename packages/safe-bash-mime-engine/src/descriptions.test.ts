import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

// Recorded with file/libmagic 5.45, LC_ALL=C, TZ=UTC. No native tool runs in tests.
test("PNG descriptions retain dimensions, depth, color and interlace", () => {
  for (const [color, depth, name] of [[0, 1, "grayscale"], [2, 16, "RGB"], [3, 4, "colormap"], [4, 8, "gray+alpha"], [6, 8, "RGBA"]] as const) {
    for (const interlace of [0, 1]) {
      const bytes = Buffer.alloc(33);
      bytes.set([137, 80, 78, 71, 13, 10, 26, 10]);
      bytes.writeUInt32BE(13, 8); bytes.write("IHDR", 12);
      bytes.writeUInt32BE(32, 16); bytes.writeUInt32BE(17, 20);
      bytes.set([depth, color, 0, 0, interlace], 24);
      assert.deepEqual(classify(bytes, false), {
        description: `PNG image data, 32 x 17, ${depth}-bit${color === 2 || color === 6 ? "/color" : ""} ${name}, ${interlace ? "interlaced" : "non-interlaced"}`,
        mime: "image/png", encoding: "binary",
      });
      assert.equal(classify(bytes.subarray(0, 28), false).mime, "application/octet-stream");
    }
  }
});

test("text descriptions distinguish LF, CRLF, CR, mixed and absent terminators", () => {
  for (const [text, suffix] of [
    ["hello\n", ""], ["hello", ", with no line terminators"],
    ["hello\r\n", ", with CRLF line terminators"], ["a\rb\r", ", with CR line terminators"],
    ["a\r\nb\rc\n", ", with CRLF, CR, LF line terminators"],
    ["hello\r", ", with no line terminators"],
  ]) {
    assert.deepEqual(classify(Buffer.from(text!), true), {
      description: `ASCII text${suffix}`, mime: "text/plain", encoding: "us-ascii",
    });
  }
  assert.equal(classify(Buffer.from("café\r\n"), true).description, "Unicode text, UTF-8, with CRLF line terminators");
  assert.equal(classify(Buffer.from("hello\0"), true).mime, "application/octet-stream");
});

test("ELF descriptions read architecture and linking from bounded endian-aware headers", () => {
  for (const wide of [false, true]) for (const little of [false, true]) for (const dynamic of [false, true]) {
    const bytes = Buffer.alloc(192);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    bytes.set([127, 69, 76, 70, wide ? 2 : 1, little ? 1 : 2, 1]);
    view.setUint16(16, 2, little); view.setUint16(18, wide ? 62 : 3, little); view.setUint32(20, 1, little);
    const header = wide ? 64 : 52, entry = wide ? 56 : 32;
    if (wide) view.setBigUint64(32, BigInt(header), little); else view.setUint32(28, header, little);
    view.setUint16(wide ? 52 : 40, header, little);
    view.setUint16(wide ? 54 : 42, entry, little); view.setUint16(wide ? 56 : 44, dynamic ? 2 : 1, little);
    view.setUint32(header, dynamic ? 2 : 1, little);
    if (dynamic) {
      view.setUint32(header + entry, 3, little);
      if (wide) { view.setBigUint64(header + entry + 8, 176n, little); view.setBigUint64(header + entry + 32, 11n, little); }
      else { view.setUint32(header + entry + 4, 176, little); view.setUint32(header + entry + 16, 11, little); }
      bytes.write("/lib/ld.so\0", 176);
    }
    const prefix = `ELF ${wide ? 64 : 32}-bit ${little ? "LSB" : "MSB"} executable, ${wide ? "x86-64" : "Intel 80386"}, version 1 (SYSV)`;
    assert.deepEqual(classify(bytes, true), {
      description: `${prefix}, ${dynamic ? "dynamically linked, interpreter /lib/ld.so" : "statically linked"}, no section header`,
      mime: "application/x-executable", encoding: "binary",
    });
    assert.equal(classify(bytes.subarray(0, header), false).description, prefix);
    if (wide) view.setBigUint64(32, 0xffffffffffffffffn, little); else view.setUint32(28, 0xffffffff, little);
    assert.equal(classify(bytes, true).description, prefix);
  }
});

test("repeated ELF interpreter headers cannot multiply metadata work or output", () => {
  const bytes = Buffer.alloc(200);
  bytes.set([127, 69, 76, 70, 2, 1, 1]);
  bytes.writeUInt16LE(2, 16); bytes.writeUInt16LE(183, 18); bytes.writeUInt32LE(1, 20);
  bytes.writeBigUInt64LE(64n, 32); bytes.writeUInt16LE(64, 52);
  bytes.writeUInt16LE(56, 54); bytes.writeUInt16LE(2, 56);
  for (const offset of [64, 120]) {
    bytes.writeUInt32LE(3, offset); bytes.writeBigUInt64LE(176n, offset + 8); bytes.writeBigUInt64LE(11n, offset + 32);
  }
  bytes.write("/lib/ld.so\0", 176);
  assert.equal(classify(bytes, true).description,
    "ELF 64-bit LSB executable, ARM aarch64, version 1 (SYSV), statically linked, interpreter /lib/ld.so, no section header");
});

test("ELF symbol metadata requires the complete section table", () => {
  const bytes = Buffer.alloc(128);
  bytes.set([127, 69, 76, 70, 2, 2, 1]);
  bytes.writeUInt16BE(1, 16); bytes.writeUInt16BE(183, 18); bytes.writeUInt32BE(1, 20);
  bytes.writeBigUInt64BE(64n, 40); bytes.writeUInt16BE(64, 58); bytes.writeUInt16BE(1, 60);
  const description = "ELF 64-bit MSB relocatable, ARM aarch64, version 1 (SYSV)";
  assert.equal(classify(bytes, true).description, description + ", stripped");
  bytes.writeUInt32BE(2, 68);
  assert.equal(classify(bytes, true).description, description + ", not stripped");
  assert.equal(classify(bytes.subarray(0, 127), false).description, description);
});
