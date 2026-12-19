import assert from "node:assert/strict";
import { it } from "node:test";
import { parseMkv, probeMkv } from "./containers/mkv.js";
import fixture from "./fixtures/mkv-cover-packet.json" with { type: "json" };

it("retains PNG FileData as a borrowed packet payload without inventing timestamps or positions", () => {
  const bytes = Buffer.from(fixture.mixedHex, "hex");
  const attachment = parseMkv(bytes).attachments.at(-1)!;
  const probe = probeMkv(bytes, { showPackets: true, limits: fixture.limits });
  const packet = probe.packets![0]!;
  assert.deepEqual(packet, { codec_type: "video", stream_index: 5, size: "72", pos: "-1", flags: "K__" });
  const data = probe.packetData!.get(`${packet.stream_index}:${packet.pos}:${packet.size}`)!;
  assert.equal(data.buffer, bytes.buffer);
  assert.equal(data.byteOffset, attachment.data.byteOffset);
  assert.deepEqual(data, attachment.data);
  assert.equal(probe.streams[5]!.nb_read_packets, "1");
  const metadata = probeMkv(bytes);
  assert.equal(metadata.packets, undefined);
  assert.equal(metadata.packetData, undefined);
});
