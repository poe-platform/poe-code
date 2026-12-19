import assert from "node:assert/strict";
import { it } from "node:test";
import { assAst } from "./containers/ass.js";
import { encodeUtf8 } from "./binary.js";

// FFmpeg n7.0.2 assdec.c retains read order, layer and event fields in packets.
const input = encodeUtf8("[Script Info]\nScriptType: v4.00+\n[Events]\n"
  + "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
  + "Dialogue: 2,0:00:01.25,0:00:02.75,Default,Reader,0010,0020,0030,,First\\Nline\n"
  + "Dialogue: 0,0:00:03.00,0:00:04.50,Default,,0,0,0,,Last & final\n");
const payloads = ["0,2,Default,Reader,0010,0020,0030,,First\\Nline", "1,0,Default,,0,0,0,,Last & final"];

it("probes encoded ASS packets with their centisecond timestamps", () => {
  const plugin = assAst();
  const probe = plugin.probe(input, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => Number(packet.size)), payloads.map(text => encodeUtf8(text).length));
  assert.equal(probe.streams[0]!.time_base, "1/100");
  assert.deepEqual(probe.packets!.map(packet => [packet.pts, packet.dts, packet.duration,
    packet.pts_time, packet.duration_time]), [[125, 125, 150, "1.250000", "1.500000"], [300, 300, 150, "3.000000", "1.500000"]]);
  for (const [index, packet] of probe.packets!.entries()) {
    assert.deepEqual(probe.packetData!.get(`${packet.pos}:${packet.size}`), encodeUtf8(payloads[index]!));
  }
  assert.equal(plugin.probe(input).packetData, undefined);
});

it("keeps ASS frame decoding separate from raw packet probing", () => {
  const probe = assAst().probe(input, { showPackets: true, showFrames: true });
  assert.deepEqual(probe.frames!.map(frame => [frame.pts, frame.pkt_size]), [[1250, "10"], [3000, "12"]]);
});

it("retains ASS read order when sorting equal-sized packets by timestamp", () => {
  const bytes = encodeUtf8("[Script Info]\n[Events]\n"
    + "Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,Later\n"
    + "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,First\n");
  const probe = assAst().probe(bytes, { showPackets: true });
  assert.deepEqual(probe.packets!.map(packet => new TextDecoder().decode(
    probe.packetData!.get(`${packet.pos}:${packet.size}`))),
  ["1,0,Default,,0,0,0,,First", "0,0,Default,,0,0,0,,Later"]);
});
