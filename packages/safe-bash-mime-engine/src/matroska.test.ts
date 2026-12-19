import assert from "node:assert/strict";
import { test } from "node:test";
import { ebmlMimeType } from "./ebml.js";
import { acceptsMimeType, sniffMimeType } from "./index.js";

// Through the complete Tracks element of pcm64-acm.mka (FFprobe: one pcm_s64le audio track).
const recordedAudio = Buffer.from("GkXfo6NChoEBQveBAULygQRC84EIQoKIbWF0cm9za2FCh4EEQoWBAhhTgGcBAAAAAAAChhFNm3TAv4QOsKTfTbuLU6uEFUmpZlOsgaFNu4tTq4QWVK5rU6yB7027jFOrhBJUw2dTrIIBbU27jFOrhBxTu2tTrIICauwBAAAAAAAAUwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFUmpZsm/hCk7F74q17GDD0JATYCMTGF2ZjYxLjEuMTAwV0GMTGF2ZjYxLjEuMTAwc6SQhI33pqdeQLRdkJwIrSmyDESJiEAAAAAAAAAAFlSua/m/hP09Wb6uAQAAAAAAAGrXgQFzxYh5XXHrK8f/P5yBACK1nIN1bmSIgQCDgQKGiEFfTVMvQUNN4ZGfgQG1iEC/QAAAAAAAYmSBQFXugQBjoqj+/wEAQB8AAAD6AAAIAEAAFgBAAAQAAAABAAAAAAAQAIAAAKoAOJtx", "base64");
const header = Buffer.from("1a45dfa38b4282886d6174726f736b61", "hex");
const audio = Buffer.from("ae83838102", "hex");
const video = Buffer.from("ae83838101", "hex");
const subtitle = Buffer.from("ae83838111", "hex");
function matroska(...entries: Uint8Array[]): Buffer {
  const tracks = Buffer.concat(entries);
  return Buffer.concat([header, Buffer.from("18538067ff1654ae6b", "hex"), Buffer.from([0x80 + tracks.length]), tracks]);
}

test("Matroska uses complete recorded audio track metadata from a bounded prefix", () => {
  assert.equal(ebmlMimeType(recordedAudio), "audio/matroska");
  assert.equal(ebmlMimeType(matroska(audio)), "audio/matroska");
  assert.equal(ebmlMimeType(matroska(audio, audio, subtitle)), "audio/matroska");
  assert.equal(ebmlMimeType(matroska(Buffer.from("ae8483820002", "hex"))), "audio/matroska");
  const unknownSegment = Buffer.from(recordedAudio);
  unknownSegment.fill(0xff, 44, 52);
  unknownSegment[44] = 1;
  assert.equal(ebmlMimeType(unknownSegment), "audio/matroska");
  const view = Buffer.concat([Buffer.alloc(11), recordedAudio]).subarray(11);
  assert.equal(ebmlMimeType(view), "audio/matroska");
});

test("Matroska preserves video and requires a complete, unambiguous track list", () => {
  for (const bytes of [
    matroska(audio, video), matroska(video, audio), matroska(subtitle), matroska(),
    matroska(audio, Buffer.from("ae80", "hex")),
    matroska(Buffer.from("ae83838100", "hex")),
    matroska(Buffer.from("ae86838102838101", "hex")),
    matroska(Buffer.from("ae83838202", "hex")),
    matroska(Buffer.from("aeff838102", "hex")),
    matroska(audio, video).subarray(0, -5),
    matroska(audio).subarray(0, -1),
    recordedAudio.subarray(0, -1), header,
  ]) assert.equal(ebmlMimeType(bytes), "video/x-matroska", bytes.toString("hex"));
  for (let end = 40; end < recordedAudio.length; end++) {
    assert.equal(ebmlMimeType(recordedAudio.subarray(0, end)), "video/x-matroska", `prefix ${end}`);
  }
});

test("Matroska does not inspect tracks beyond the sniffing or segment boundary", () => {
  const padded = Buffer.concat([header, Buffer.from("18538067ffec5000", "hex"), Buffer.alloc(4096), matroska(audio).subarray(header.length + 5)]);
  assert.equal(ebmlMimeType(padded), "video/x-matroska");
  const emptySegment = matroska(audio);
  emptySegment[header.length + 4] = 0x80;
  assert.equal(ebmlMimeType(emptySegment), "video/x-matroska");
  const unknownTracks = matroska(audio);
  unknownTracks[header.length + 9] = 0xff;
  assert.equal(ebmlMimeType(unknownTracks), "video/x-matroska");
});

test("extensionless and misleading filenames accept recorded Matroska audio", () => {
  for (const path of ["/input", "/input.mka", "/input.txt"]) {
    const mime = sniffMimeType(path, recordedAudio);
    assert.equal(mime, "audio/matroska");
    assert.equal(acceptsMimeType(["audio/*"], mime), true);
  }
  assert.equal(sniffMimeType("/input.mka", matroska(audio, video)), "video/x-matroska");
});
