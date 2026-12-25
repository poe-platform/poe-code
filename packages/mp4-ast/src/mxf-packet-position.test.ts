import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { mxfAst } from "./containers/mxf.js";

const input = gunzipSync(readFileSync(new URL("./fixtures/mxf-packet-position.mxf.gz", import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/mxf-packet-position.json", import.meta.url), "utf8")) as {
  inputSha256: string;
  packets: { pos: string; size: string }[];
};

for (const runIn of [0, 64]) {
  it(`reports MXF essence KLV positions while retaining payload spans (${runIn} run-in bytes)`, () => {
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSha256);
    const bytes = Buffer.concat([Buffer.alloc(runIn, 0xff), input]);
    const plugin = mxfAst();
    const probe = plugin.probe(bytes, { showPackets: true });
    assert.deepEqual(probe.packets?.map(({ pos, size }) => ({ pos, size })),
      reference.packets.map(({ pos, size }) => ({ pos: String(Number(pos) + runIn), size })));
    const samples = plugin.parse(bytes).tracks[0]!.samples;
    for (const [index, expected] of reference.packets.entries()) {
      const start = Number(expected.pos) + runIn;
      const payload = bytes.subarray(start + 20, start + 20 + Number(expected.size));
      const sample = samples[index]!;
      assert.equal(sample.offset, start);
      assert.equal(sample.data.buffer, bytes.buffer);
      assert.deepEqual(sample.data, payload);
      assert.deepEqual(probe.packetData?.get(`0:${start}:${expected.size}`), payload);
    }
  });
}

it("retains KLV positions with a shorter BER length encoding", () => {
  // The reference muxer uses three BER length bytes; these payloads fit in two.
  const bytes = Buffer.concat([
    input.subarray(0, 6160), Buffer.from([0x82]), input.subarray(6162, 38416),
    Buffer.from([0x82]), input.subarray(38418)
  ]);
  const probe = mxfAst().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets?.map(({ pos, size }) => ({ pos, size })), [
    { pos: "6144", size: "31417" }, { pos: "38399", size: "41967" }
  ]);
  assert.deepEqual(probe.packetData?.get("0:6144:31417"), input.subarray(6164, 37581));
  assert.deepEqual(probe.packetData?.get("0:38399:41967"), input.subarray(38420, 80387));
});
