import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { asfAst } from "./containers/asf.js";

// FFprobe 6.1.1-3ubuntu5: grouped WMV2 payloads, interleaved WMV2/WMA2,
// and video objects fragmented across multiple ASF transport packets.
const references = JSON.parse(readFileSync(new URL("./fixtures/probe-containers/asf-packet-positions.json", import.meta.url), "utf8")) as Record<string,
  { stream_index: number; pts: number; pos: string; size: string; data_hash: string }[]>;
for (const [name, packets] of Object.entries(references)) {
  it(`preserves ASF transport positions and payloads for ${name}`, () => {
    const bytes = readFileSync(new URL(`./fixtures/probe-containers/${name}`, import.meta.url));
    const plugin = asfAst();
    const doc = plugin.parse(bytes);
    const probe = plugin.probe(bytes, { showPackets: true });
    for (const [streamIndex, track] of doc.tracks.entries()) {
      const expected = packets.filter(packet => packet.stream_index === streamIndex);
      assert.deepEqual(probe.packets!.filter(packet => packet.stream_index === streamIndex)
        .map(({ pos, size }) => ({ pos, size })), expected.map(({ pos, size }) => ({ pos, size })));
      for (const [index, sample] of track.samples.entries()) {
        assert.equal(createHash("sha256").update(sample.data).digest("hex"), expected[index]!.data_hash.slice(7));
        assert.ok(sample.offset! > Number(expected[index]!.pos));
        assert.deepEqual(probe.packetData!.get(`${streamIndex}:${sample.offset}:${sample.size}`), sample.data);
      }
    }
  });
}
