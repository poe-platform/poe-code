import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { it } from "node:test";
import { decodeAacTrack, parseMp4, parseWav, serializeWav } from "./index.js";

// External H.264/AAC source; reference: ffmpeg -i aac-external.mp4 -vn -c:a pcm_f32le -f f32le.
const source = readFileSync(new URL("./fixtures/aac-external.mp4", import.meta.url));
const reference = inflateSync(readFileSync(new URL("./fixtures/aac-reference.f32.zlib", import.meta.url)));

it("extracts the complete external AAC waveform with priming removed", () => {
  const pcm = parseWav(serializeWav(parseMp4(source))).tracks[0]!.decodedAudio!;
  assert.equal(pcm.sampleRate, 24000);
  assert.equal(pcm.channels, 1);
  assert.equal(pcm.channelData[0]!.length, 192000);
  const view = new DataView(reference.buffer, reference.byteOffset, reference.byteLength);
  let maximumError = 0;
  for (let i = 0; i < 192000; i++) {
    maximumError = Math.max(maximumError, Math.abs(pcm.channelData[0]![i]! - view.getFloat32(i * 4, true)));
  }
  assert.ok(maximumError < 0.00008, `maximum waveform error: ${maximumError}`);
});

it("honors multiple edits and explicit empty edits without losing waveform samples", () => {
  const doc = parseMp4(source);
  const track = doc.tracks.find(track => track.type === "audio")!;
  const edited = { ...track, editList: [
    { segmentDuration: 240, mediaTime: -1, mediaRateInteger: 1, mediaRateFraction: 0 },
    { segmentDuration: 1200, mediaTime: 1024 + 3000, mediaRateInteger: 1, mediaRateFraction: 0 },
    { segmentDuration: 600, mediaTime: 1024 + 7000, mediaRateInteger: 1, mediaRateFraction: 0 }
  ] };
  const full = parseWav(serializeWav(doc)).tracks[0]!.decodedAudio!.channelData[0]!;
  const result = parseWav(serializeWav({ ...doc, tracks: [edited] })).tracks[0]!.decodedAudio!.channelData[0]!;
  assert.deepEqual(result, Float32Array.from([...new Float32Array(240), ...full.slice(3000, 4200), ...full.slice(7000, 7600)]));
});

it("rejects corrupt packets, missing presentation segments and unsupported edit rates", () => {
  const doc = parseMp4(source);
  const track = doc.tracks.find(track => track.type === "audio")!;
  for (const samples of [
    track.samples.filter((_, index) => index !== 20),
    track.samples.slice(0, -1),
    track.samples.map((sample, index) => index === 20 ? { ...sample, data: Uint8Array.of(255) } : sample)
  ]) {
    assert.throws(() => serializeWav({ ...doc, tracks: [{ ...track, samples }] }), /AAC/);
  }
  assert.throws(() => serializeWav({ ...doc, tracks: [{ ...track,
    editList: track.editList!.map(edit => ({ ...edit, mediaRateInteger: 2 })) }] }), /AAC edit/);
});

it("retains the final decoded frame only when requested by the caller", () => {
  const doc = parseMp4(source);
  const track = doc.tracks.find(track => track.type === "audio")!;
  const exact = decodeAacTrack(doc, track).channelData[0]!;
  const full = decodeAacTrack(doc, track, true).channelData[0]!;
  assert.equal(exact.length, 192000);
  assert.equal(full.length, 192512);
  assert.deepEqual(full.subarray(0, exact.length), exact);
  const aligned = { ...track, editList: [{ segmentDuration: 1024, mediaTime: 1024,
    mediaRateInteger: 1, mediaRateFraction: 0 }] };
  assert.equal(decodeAacTrack(doc, aligned, true).channelData[0]!.length, 1024);
});

it("admits AAC channels and tail copies, retaining only returned PCM ownership", async () => {
  const { MediaBudgetTracker } = await import("./types.js");
  const doc = parseMp4(source);
  const track = doc.tracks.find(track => track.type === "audio")!;
  for (const preserveTail of [false, true]) {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(17);
    const audio = decodeAacTrack(doc, track, preserveTail, budget);
    const bytes = audio.channelData.reduce((total, channel) => total + channel.byteLength, 0);
    assert.equal(budget.getStats().currentMemoryBytes, 17 + bytes);
    assert.ok(budget.getStats().peakMemoryBytes > 17 + bytes);
    for (const maxMemoryBytes of [64, bytes, budget.getStats().peakMemoryBytes - 1]) {
      const limited = new MediaBudgetTracker({ maxMemoryBytes });
      limited.allocateMemory(17);
      assert.throws(() => decodeAacTrack(doc, track, preserveTail, limited), /maxMemoryBytes/);
      assert.equal(limited.getStats().currentMemoryBytes, 17);
    }
  }
});

it("releases AAC ownership on corrupt packets and cancellation between frames", async () => {
  const { MediaBudgetTracker } = await import("./types.js");
  const doc = parseMp4(source);
  const track = doc.tracks.find(track => track.type === "audio")!;
  for (const cancel of [false, true]) {
    let checks = 0;
    const reason = new Error("cancelled AAC");
    const budget = new class extends MediaBudgetTracker {
      override checkCpu() { if (cancel && ++checks === 6) throw reason; }
    }();
    budget.allocateMemory(17);
    const samples = cancel ? track.samples : track.samples.map((sample, index) =>
      index === 2 ? { ...sample, data: Uint8Array.of(255) } : sample);
    assert.throws(() => decodeAacTrack(doc, { ...track, samples }, true, budget),
      cancel ? error => error === reason : /AAC/);
    assert.equal(budget.getStats().currentMemoryBytes, 17);
  }
});

it("releases temporary AAC channels when serializing raw PCM or WAV", async () => {
  const { MediaBudgetTracker } = await import("./types.js");
  const { rawAudioAsts } = await import("./containers/raw-audio.js");
  const doc = parseMp4(source);
  const raw = rawAudioAsts().find(ast => ast.formatName === "f32le")!;
  for (const serialize of [serializeWav, raw.serialize]) {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(17);
    const output = serialize(doc, { budget });
    assert.equal(budget.getStats().currentMemoryBytes, 17 + output.byteLength);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 64 });
    limited.allocateMemory(17);
    assert.throws(() => serialize(doc, { budget: limited }), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 17);
  }
});
