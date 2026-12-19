import assert from "node:assert/strict";
import { it } from "node:test";
import fixtures from "./fixtures/ico-bmp-formats.json" with { type: "json" };
import { icoAst } from "./containers/ico.js";

it("exposes ICO sample payloads by stream when packets are requested", () => {
  for (const { inputHex } of fixtures) {
    const bytes = Buffer.from(inputHex, "hex");
    const doc = icoAst().parse(bytes);
    const result = icoAst().probe(bytes, { showPackets: true });
    assert.equal(result.packetData?.size, doc.tracks.length);
    for (const packet of result.packets!) {
      assert.deepEqual(result.packetData?.get(`${packet.stream_index}:${packet.pos}:${packet.size}`),
        doc.tracks[packet.stream_index]!.samples[0]!.data);
    }
    assert.equal(icoAst().probe(bytes).packetData, undefined);
  }
});
