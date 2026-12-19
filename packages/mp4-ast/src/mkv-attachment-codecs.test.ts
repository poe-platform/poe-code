import assert from "node:assert/strict";
import { it } from "node:test";
import { probeMkv } from "./containers/mkv.js";
import { writeVintSize } from "./containers/ebml.js";

function element(id: number[], ...children: Uint8Array[]): Uint8Array {
  const payload = Buffer.concat(children);
  return Buffer.concat([Uint8Array.from(id), writeVintSize(payload.length), payload]);
}

it("uses case-sensitive MIME prefixes for attachment codecs without inspecting payloads", () => {
  const mimes = ["application/x-font-ttf", "application/x-font-extra", "APPLICATION/x-font", "font/ttf", "text/plain"];
  const bytes = Buffer.concat([
    element([0x1a, 0x45, 0xdf, 0xa3]),
    element([0x18, 0x53, 0x80, 0x67],
      element([0x19, 0x41, 0xa4, 0x69], ...mimes.map(mime => element([0x61, 0xa7],
        element([0x46, 0x6e], Buffer.from("example.bin")),
        element([0x46, 0x60], Buffer.from(mime)),
        element([0x46, 0x5c], Uint8Array.of(0))))))
  ]);
  const probe = probeMkv(bytes, { showPackets: true, showFrames: true });
  assert.deepEqual(probe.streams.map(stream => stream.codec_name), ["ttf", "ttf", undefined, undefined, undefined]);
  assert.deepEqual(probe.streams.map(stream => stream.codec_long_name), ["TrueType font", "TrueType font", undefined, undefined, undefined]);
  for (const stream of probe.streams) {
    assert.equal(stream.codec_type, "attachment");
    assert.equal(stream.extradata_size, 1);
    assert.ok(stream.codecData instanceof Uint8Array);
    assert.equal(stream.codecData.buffer, bytes.buffer);
  }
  assert.deepEqual(probe.packets, []);
  assert.deepEqual(probe.frames, []);
});
