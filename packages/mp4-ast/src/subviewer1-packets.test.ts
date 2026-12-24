import assert from "node:assert/strict";
import { it } from "node:test";
import { subviewer1Ast } from "./containers/subviewer1.js";
import { serializeSubtitleDocument } from "./containers/adapters.js";

for (const newline of ["\n", "\r\n", "\r"]) {
  it(`preserves SubViewer v1 packet bytes and source positions with ${JSON.stringify(newline)}`, () => {
    const input = new TextEncoder().encode([
      "******** START SCRIPT ********", "[00:00:01]", "First", "[00:00:03]", "Second", "[00:00:05]", ""
    ].join(newline));
    const plugin = subviewer1Ast();
    const probe = plugin.probe(input, { showPackets: true });
    const first = 40 + 2 * newline.length;
    const second = first + 15 + 2 * newline.length;
    assert.deepEqual(probe.packets!.map(({ pts, duration, size, pos }) => ({ pts, duration, size, pos })), [
      { pts: 1, duration: 2, size: "6", pos: String(first) },
      { pts: 3, duration: 2, size: "7", pos: String(second) }
    ]);
    const payloads = [new Uint8Array([70, 105, 114, 115, 116, 0]), new Uint8Array([83, 101, 99, 111, 110, 100, 0])];
    for (const [index, packet] of probe.packets!.entries()) {
      const data = probe.packetData!.get(`${packet.pos}:${packet.size}`)!;
      assert.deepEqual(data, payloads[index]);
    }
    assert.deepEqual(plugin.parse(input, { decodeSubtitles: false }).tracks[0]!.samples.map(sample => sample.data), payloads);
    const decoded = plugin.parse(input);
    assert.deepEqual(decoded.tracks[0]!.samples.map(sample => new TextDecoder().decode(sample.data)), ["First", "Second"]);
    for (const format of ["srt", "webvtt"] as const) {
      const output = new TextDecoder().decode(serializeSubtitleDocument(decoded, format));
      assert.ok(output.includes("First\n") && output.includes("Second\n"));
      assert.ok(!output.includes("\0"));
    }
    assert.equal(plugin.probe(input).packetData, undefined);
  });
}

it("retains original SubViewer v1 bytes and does not invent an EOF terminator", () => {
  const prefix = new TextEncoder().encode("[00:00:01]\n");
  const payload = new Uint8Array([0xc3, 0xa9, 0xff]);
  const input = new Uint8Array([...prefix, ...payload]);
  const plugin = subviewer1Ast();
  const sample = plugin.parse(input, { decodeSubtitles: false }).tracks[0]!.samples[0]!;
  assert.equal(sample.offset, prefix.length);
  assert.equal(sample.size, 3);
  assert.deepEqual(sample.data, payload);
});

it("probes only the native first caption line while preserving decoded multiline exports", () => {
  const input = new TextEncoder().encode("[00:00:01]\nÉté\nAnother line\n[00:00:03]\n\n");
  const plugin = subviewer1Ast();
  const probe = plugin.probe(input, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => [packet.pos, packet.size]), [["11", "6"]]);
  assert.deepEqual(probe.packetData!.get("11:6"), new Uint8Array([0xc3, 0x89, 116, 0xc3, 0xa9, 0]));
  assert.equal(new TextDecoder().decode(plugin.parse(input).tracks[0]!.samples[0]!.data), "Été\nAnother line");
});

it("retains the native packet length at the SubViewer line buffer boundary", () => {
  for (const length of [4094, 4095, 4096]) {
    const input = new TextEncoder().encode(`[00:00:01]\n${"x".repeat(length)}\n[00:00:03]\n\n`);
    const sample = subviewer1Ast().parse(input, { decodeSubtitles: false }).tracks[0]!.samples[0]!;
    assert.equal(sample.size, 4095);
    assert.equal(sample.data.at(-1), length === 4094 ? 0 : 120);
  }
});
