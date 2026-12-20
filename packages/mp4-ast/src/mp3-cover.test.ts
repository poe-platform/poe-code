import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { MediaBudgetTracker, mp3Ast } from "./index.js";

const bytes = readFileSync(new URL("./fixtures/mp3-jpeg-cover.mp3", import.meta.url));
const options = { showPackets: true, showFrames: true };

it("retains the ID3 JPEG as stream 1 with one packet and frame", async () => {
  const plugin = mp3Ast();
  for (const result of [plugin.probe(bytes, options), await plugin.probeMetadata!({
    size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + length); }
  }, options), await plugin.probeMetadata!({
    size: bytes.length, async read(offset, length) { return bytes.subarray(offset, offset + Math.min(length, 7)); }
  }, options)]) {
    assert.equal(result.streams[0]!.codec_type, "audio");
    assert.deepEqual(result.streams.slice(1).map(s => [s.index, s.codec_name, s.width, s.height, s.disposition?.attached_pic, { title: s.tags?.title, comment: s.tags?.comment }]),
      [[1, "mjpeg", 16, 8, 1, { title: "Front", comment: "Cover (front)" }]]);
    assert.deepEqual(Array.from(result.packets!).filter(p => p.stream_index === 1).map(p => [p.size, p.flags]), [["270", "K__"]]);
    assert.deepEqual(Array.from(result.frames!).filter(f => f.stream_index === 1).map(f => [f.width, f.height]), [[16, 8]]);
  }
});

it("accounts for picture retention before reading its payload", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 128 });
  await assert.rejects(mp3Ast().probeMetadata!({ size: bytes.length, async read(offset, length) {
    assert.ok(length <= 16384);
    assert.ok(offset >= 0 && offset + length <= bytes.length);
    return bytes.subarray(offset, offset + length);
  } }, { ...options, budget }), /maxMemoryBytes/);
});

it("cancels during picture replay and rejects APIC spans beyond the tag", async () => {
  const controller = new AbortController();
  let pictureReads = 0;
  await assert.rejects(mp3Ast().probeMetadata!({ size: bytes.length, async read(offset, length) {
    if (offset === 38 && ++pictureReads === 2) controller.abort(new Error("cancelled cover"));
    return bytes.subarray(offset, offset + length);
  } }, { ...options, signal: controller.signal }), /cancelled cover/);
  const malformed = Buffer.from(bytes);
  malformed.writeUInt32BE(bytes.length, 32);
  await assert.rejects(mp3Ast().probeMetadata!({ size: malformed.length, async read(offset, length) {
    assert.ok(offset + length <= malformed.length);
    return malformed.subarray(offset, offset + length);
  } }, options), /Truncated/);
});
