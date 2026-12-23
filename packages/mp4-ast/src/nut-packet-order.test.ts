import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { nutAst } from "./containers/nut.js";
import type { MediaProbePacket } from "./types.js";

// FFmpeg/FFprobe 7.0.2: two 3x2 RGB24 frames at 4 fps and 6000 mono
// PCM16 samples at 8 kHz. Video bytes are (i * 19 + 7) % 256; audio samples
// are (i % 101 - 50) * 127. Mux with -c:v rawvideo -c:a pcm_s16le -f nut.
// Recorded rows: ffprobe -v error -show_packets
// -show_entries packet=stream_index,pts,duration,size -of json in.nut
const fixture = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/nut-packet-order.json.gz", import.meta.url)
)).toString()) as { input: string; packets: Pick<MediaProbePacket, "stream_index" | "pts" | "duration" | "size">[] };
const bytes = Buffer.from(fixture.input, "base64");
const ast = nutAst();

it("preserves native NUT demux order across tracks with different time bases", () => {
  const probe = ast.probe(bytes, { showPackets: true });
  assert.deepEqual(probe.streams.map(stream => stream.time_base), ["1/65536", "1/8000"]);
  assert.deepEqual(probe.packets!.map(({ stream_index, pts, duration, size }) =>
    ({ stream_index, pts, duration, size })), fixture.packets);
  const positions = probe.packets!.map(packet => Number(packet.pos));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
});

it("preserves recorded single-track NUT packet rows", () => {
  const rgb = readFileSync(new URL("./fixtures/rgb.nut", import.meta.url));
  const packets = ast.probe(rgb, { showPackets: true }).packets!;
  assert.deepEqual(packets.map(({ stream_index, pts, duration, size }) =>
    [stream_index, pts, duration, size]), [
    [0, 0, 16384, "18"],
    [0, 16384, 16384, "18"],
    [0, 32768, 16384, "18"],
    [0, 49152, 16384, "18"]
  ]);
});

it("keeps NUT packet probing bounded and optional", () => {
  assert.equal(ast.probe(bytes).packets, undefined);
  assert.throws(() => ast.probe(bytes, { showPackets: true, limits: { maxSamplesPerTrack: 4 } }), /limit/i);
  assert.throws(() => ast.probe(bytes, { showPackets: true, limits: { maxInputBytes: bytes.length - 1 } }), /limit/i);
  assert.throws(() => ast.probe(bytes, { showPackets: true, limits: { maxDurationSeconds: 0.1 } }), /limit/i);
  assert.equal(ast.probe(bytes, { showPackets: true, limits: { maxMemoryBytes: 1 } }).packets!.length, 14);
});
