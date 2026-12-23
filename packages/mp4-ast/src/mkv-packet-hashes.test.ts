import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import fixture from "./fixtures/mkv-packet-hashes.json" with { type: "json" };
import laces from "./fixtures/mkv-laces.json" with { type: "json" };

for (const sample of [{ name: "native video and audio", ...fixture }, ...laces]) {
  it(`borrows the individual packet payloads for ${sample.name}`, () => {
    const bytes = Buffer.concat([Buffer.alloc(7), Buffer.from(sample.hex, "hex")]).subarray(7);
    const probe = probeMkv(bytes, { showPackets: true });
    assert.deepEqual(probe.packets!.map(packet => {
      const replayed = JSON.parse(JSON.stringify(packet)) as typeof packet;
      const data = probe.packetData!.get(`${replayed.stream_index}:${replayed.dataOffset}:${replayed.size}`)!;
      assert.equal(data.buffer, bytes.buffer);
      assert.ok(data.byteOffset >= bytes.byteOffset);
      assert.ok(data.byteOffset + data.byteLength <= bytes.byteOffset + bytes.byteLength);
      return { stream_index: packet.stream_index, size: packet.size,
        data_hash: "SHA256:" + createHash("sha256").update(data).digest("hex") };
    }), sample.packets);
    assert.equal(probeMkv(bytes).packetData, undefined);
    assert.equal(bytes.toString("hex"), sample.hex);
  });
}

it("enforces sample limits for laced blocks", () => {
  assert.throws(() => parseMkv(Buffer.from(laces[0]!.hex, "hex"), { limits: { maxSamplesPerTrack: 2 } }), /maxSamplesPerTrack/);
});

for (const [name, header] of [["fixed-simple", [3]], ["xiph-simple", [255]],
  ["ebml-simple", [2, 0x84, 0x80]], ["ebml-simple", [2, 0xff]]] as const) {
  it(`rejects invalid ${name} lace sizes ${header.join(",")}`, () => {
    const bytes = Buffer.from(laces.find(lace => lace.name === name)!.hex, "hex");
    const offset = parseMkv(bytes).tracks[0]!.samples[0]!.offset!;
    bytes.set(header, offset + 4);
    assert.throws(() => parseMkv(bytes), /Invalid Matroska lacing/);
  });
}
