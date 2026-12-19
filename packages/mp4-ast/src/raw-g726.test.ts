import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { allMediaAsts, parseWav, serializeWav } from "./containers/adapters.js";
import { parseRawAudio } from "./containers/raw-audio.js";
import { MediaBudgetTracker } from "./types.js";

const pcm = Buffer.alloc(2050);
for (let i = 0; i < 1025; i++) pcm.writeInt16LE((733 * i) % 16384 - 8192, i * 2);
const doc = parseRawAudio(pcm, "s16le", { sampleRate: 8000, channels: 1 });

it("registers the raw G.726 muxer and matches recorded FFmpeg 5.1.4 bytes", () => {
  const muxer = allMediaAsts().find(plugin => plugin.id === "g726");
  assert.ok(muxer);
  assert.equal(muxer.canMux, true);
  const output = muxer.serialize(doc, { audioCodec: "g726", audioBitrate: 32000 });
  assert.equal(output.length, 513);
  assert.equal(output.at(-1), 0x20);
  assert.equal(createHash("sha256").update(output).digest("hex"),
    "ae30f5f72707cae442c46b58e3b68455577f84d786e5329730e1d61a2e2ad37a");
  assert.deepEqual(muxer.serialize(doc), output);
  const wav = parseWav(serializeWav(doc, { audioCodec: "g726", audioBitrate: 32000 }), { decodeAudio: false });
  assert.deepEqual(muxer.serialize(wav, { audioCodec: "copy" }), output);
});

it("accounts for the padded byte in raw G.726 memory and output limits", () => {
  const muxer = allMediaAsts().find(plugin => plugin.id === "g726")!;
  for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
    assert.throws(() => muxer.serialize(doc, { limits: { [limit]: 512 } }), { limitName: limit });
    assert.equal(muxer.serialize(doc, { limits: { [limit]: 513 } }).length, 513);
  }
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { throw new Error("CPU budget exhausted"); };
  assert.throws(() => muxer.serialize(doc, { budget }), /CPU budget/);
});

it("rejects unsupported raw G.726 encoding settings and incompatible copy packets", () => {
  const muxer = allMediaAsts().find(plugin => plugin.id === "g726")!;
  assert.throws(() => muxer.serialize(doc, { audioCodec: "g726le" }), /codec/i);
  assert.throws(() => muxer.serialize(doc, { audioBitrate: 24000 }), /32000/);
  assert.throws(() => muxer.serialize(parseRawAudio(pcm, "s16le", { sampleRate: 16000 })), /8000/);
  assert.throws(() => muxer.serialize(parseRawAudio(pcm, "s16le", { sampleRate: 8000, channels: 2 })), /mono/);
  assert.throws(() => muxer.serialize(doc, { audioCodec: "copy" }), /G.726/);
});
