import assert from "node:assert/strict";
import { test } from "node:test";
import { classify } from "./classify.js";

const flac = Buffer.from("664c614380000022100010000000000000000ac442f0000000000000000000000000000000000000000000", "hex");
const mp3 = Buffer.concat([Buffer.from("fffb9000", "hex"), Buffer.alloc(413), Buffer.from("fffb9000", "hex"), Buffer.alloc(413)]);
const id3 = Buffer.from("49443304000000000000", "hex");

function ogg(packet: string): Buffer {
  const header = Buffer.alloc(28);
  header.write("OggS"); header[5] = 2; header[26] = 1; header[27] = packet.length;
  return Buffer.concat([header, Buffer.from(packet, "latin1")]);
}

// MIME values recorded with file 5.45, LC_ALL=C, TZ=UTC. Human output is semantic.
for (const [name, bytes, mime, description] of [
  ["FLAC", flac, "audio/flac", "FLAC audio"],
  ["Ogg Vorbis", ogg("\x01vorbis" + "\0".repeat(23)), "audio/ogg", "Vorbis audio"],
  ["Ogg Opus", ogg("OpusHead\x01\x02" + "\0".repeat(9)), "audio/ogg", "Opus audio"],
  ["Ogg Theora", ogg("\x80theora" + "\0".repeat(35)), "video/ogg", "Theora video"],
  ["MP3", mp3, "audio/mpeg", "MPEG"],
  ["ID3 MP3", Buffer.concat([id3, mp3]), "audio/mpeg", "MPEG"],
  ["Java class", Buffer.from("cafebabe0000003d0001", "hex"), "application/x-java-applet", "compiled Java class"],
  ["Mach-O", Buffer.from("cffaedfe07000001030000000200000000000000000000000000000000000000", "hex"), "application/x-mach-binary", "Mach-O"],
  ["universal Mach-O", Buffer.from("cafebabe0000000101000007000000030000001c0000002000000000cffaedfe07000001030000000200000000000000000000000000000000000000", "hex"), "application/x-mach-binary", "Mach-O universal"],
  ["WAVE neighbor", Buffer.from("524946462400000057415645666d7420100000000100010044ac000088580100020010006461746100000000", "hex"), "audio/x-wav", "WAVE"],
] as const) {
  test(`content signatures: ${name}`, () => {
    const original = Buffer.from(bytes);
    for (const complete of [true, false]) {
      const result = classify(bytes, complete);
      assert.equal(result.mime, mime);
      assert.equal(result.encoding, "binary");
      assert.ok(result.description.includes(description), result.description);
    }
    assert.deepEqual(bytes, original);
  });
}

test("Mach-O byte order and word size do not collide with Java class versions", () => {
  for (const magic of ["feedface", "feedfacf", "cefaedfe", "cffaedfe"]) {
    assert.equal(classify(Buffer.from(magic + "00".repeat(28), "hex"), true).mime, "application/x-mach-binary");
  }
  for (const version of ["0000002d", "0003002d", "ffff003d"]) {
    assert.equal(classify(Buffer.from("cafebabe" + version + "0001", "hex"), true).mime, "application/x-java-applet");
  }
  for (const count of [0, 20, 30]) {
    const bytes = Buffer.from("cafebabe00000000", "hex"); bytes.writeUInt32BE(count, 4);
    assert.equal(classify(bytes, true).mime, "application/octet-stream");
  }
});

test("audio signatures reject truncated headers, reserved MPEG fields and incomplete ID3 tags", () => {
  for (const hex of ["fffb90", "ffeb9000", "fff99000", "fffbf000", "fffb9c00", "fffb9002", "cafebabe000000"]) {
    assert.equal(classify(Buffer.from(hex, "hex"), true).mime, "application/octet-stream", hex);
  }
  assert.notEqual(classify(Buffer.from("cffaed", "hex"), true).mime, "application/x-mach-binary");
  assert.notEqual(classify(flac.subarray(0, 3), true).mime, "audio/flac");
  const oversized = Buffer.from(id3); oversized[9] = 127;
  const invalid = Buffer.from(id3); invalid[6] = 128;
  for (const tag of [id3, oversized, invalid]) {
    assert.equal(classify(Buffer.concat([tag, Buffer.from("fffb90", "hex")]), false).mime, "application/octet-stream");
  }
  const sized = Buffer.from(id3); sized[9] = 4;
  assert.equal(classify(Buffer.concat([sized, Buffer.alloc(4), mp3]), true).mime, "audio/mpeg");
});

test("Ogg codec detection respects the segment table and beginning-of-stream packet", () => {
  const bytes = ogg("OpusHead\x01\x02" + "\0".repeat(9));
  for (const [offset, value] of [[4, 1], [5, 1], [26, 255], [27, 0]] as const) {
    const changed = Buffer.from(bytes); changed[offset] = value;
    assert.equal(classify(changed, true).mime, "application/octet-stream");
  }
  assert.equal(classify(bytes.subarray(0, 35), false).mime, "application/octet-stream");
  assert.equal(classify(ogg("unknown"), true).mime, "application/octet-stream");
  const twoPackets = Buffer.concat([bytes.subarray(0, 28), Buffer.from([1]), bytes.subarray(28), Buffer.from([0])]);
  twoPackets[26] = 2;
  assert.equal(classify(twoPackets, true).mime, "audio/ogg");
});
