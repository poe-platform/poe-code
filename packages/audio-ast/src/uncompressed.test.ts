import { expect, it } from "vitest";
import { ascii, join, uint32 } from "./binary.js";
import { parseAudio, probeAudio, writeAudioMetadata } from "./index.js";

function aiff(compression?: string): Uint8Array {
  const comm = join([
    new Uint8Array([0, 1]), uint32(4), new Uint8Array([0, 16]),
    // IEEE extended 80-bit 8000 Hz.
    new Uint8Array([0x40, 0x0b, 0xfa, 0, 0, 0, 0, 0, 0, 0]),
    ...(compression ? [ascii(compression), new Uint8Array(2)] : [])
  ]);
  const body = join([
    ascii(compression ? "AIFC" : "AIFF"), ascii("COMM"), uint32(comm.length), comm,
    ascii("SSND"), uint32(16), new Uint8Array(16),
    ascii("COMT"), uint32(14), new Uint8Array([0, 1, 0, 0, 0, 0, 0, 0, 0, 4]), ascii("note")
  ]);
  return join([ascii("FORM"), uint32(body.length), body]);
}
function au(encoding = 3): Uint8Array {
  return join([ascii(".snd"), uint32(24), uint32(8), uint32(encoding), uint32(8000), uint32(1), new Uint8Array(8)]);
}

it.each([aiff(), aiff("NONE"), aiff("sowt"), au()])("probes signed PCM AIFF/AIFC and AU without decoding samples", (bytes) => {
  const before = bytes.slice();
  expect(probeAudio(bytes)).toMatchObject({ streams: [{
    codec: "pcm", sampleRate: 8000, channels: 1, bitsPerSample: 16, samples: 4, duration: 0.0005
  }] });
  expect(bytes).toEqual(before);
  expect(parseAudio(bytes).nodes.length).toBeGreaterThan(0);
  expect(() => writeAudioMetadata(bytes, { title: "unsupported" })).toThrow(/metadata/i);
});
it("reads AU float encoding and an unspecified payload size", () => {
  const bytes = au(6);
  new DataView(bytes.buffer).setUint32(8, 0xffffffff);
  expect(probeAudio(bytes)).toMatchObject({ format: "au", streams: [{ codec: "pcm_float", bitsPerSample: 32, samples: 2 }] });
});
it.each([aiff(), au()])("rejects truncated payloads and invalid timing", (bytes) => {
  expect(() => probeAudio(bytes.subarray(0, bytes.length - 1))).toThrow();
  const invalid = bytes.slice();
  if (invalid[0] === 70) invalid.fill(0, 28, 38);
  else invalid.fill(0, 16, 20);
  expect(() => probeAudio(invalid)).toThrow();
});

it("reads SoX streaming sizes as metadata while bounding SSND to physical bytes", () => {
  const bytes = aiff().subarray(0, 62).slice();
  const view = new DataView(bytes.buffer);
  view.setUint32(4, 0x7f00002e);
  view.setUint32(22, 0x3f800000);
  view.setUint32(42, 0x7f000008);
  const audio = parseAudio(bytes);
  expect(audio.streams[0]).toMatchObject({ samples: 1065353216, duration: 133169.152, sampleRate: 8000, channels: 1 });
  expect(audio.nodes.at(-1)).toMatchObject({ type: "SSND", offset: 38, size: 24 });
  expect(audio.nodes.at(-1)!.data).toEqual(bytes.subarray(46));
  expect(audio.nodes.at(-1)!.data.buffer).toBe(bytes.buffer);

  for (const length of [12, 19, 37, 45, 53])
    expect(() => parseAudio(bytes.subarray(0, length))).toThrow();
  view.setUint32(46, 9);
  expect(() => parseAudio(bytes)).toThrow("AIFF sound offset exceeds chunk");
});

it("does not treat ordinary truncated FORM, SSND or sample counts as streaming placeholders", () => {
  for (const [offset, value] of [[4, 500], [42, 500], [22, 500], [4, 0x7f00002e], [42, 0x7f000008]]) {
    const bytes = aiff();
    new DataView(bytes.buffer).setUint32(offset!, value!);
    expect(() => parseAudio(bytes)).toThrow();
  }
});

it.each([["NONE", 16], ["fl32", 32], ["fl64", 64]] as const)("preserves streamed AIFC %s header timing", (compression, bits) => {
  const bytes = aiff(compression).subarray(0, 68).slice();
  const view = new DataView(bytes.buffer);
  view.setUint32(4, 0x7f000034);
  view.setUint32(22, 0x7f000000 / (bits / 8));
  view.setUint16(26, bits);
  view.setUint32(48, 0x7f000008);
  const audio = parseAudio(bytes);
  expect(audio.streams[0]).toMatchObject({ bitsPerSample: bits, samples: 0x7f000000 / (bits / 8), sampleRate: 8000 });
  expect(audio.nodes.at(-1)!.data.length).toBe(16);
  // Even an incomplete sample at EOF cannot extend the physical node bounds.
  expect(parseAudio(bytes.subarray(0, 67)).nodes.at(-1)!.data.length).toBe(15);
});
it("rejects chunks outside FORM and unsupported AIFF/AU codecs", () => {
  const bytes = aiff();
  new DataView(bytes.buffer).setUint32(16, 500);
  expect(() => probeAudio(bytes)).toThrow();
  expect(() => probeAudio(aiff("xxxx"))).toThrow(/encoding/i);
  expect(() => probeAudio(au(99))).toThrow(/encoding/i);
});

it("retains AIFF COMT text and bounds each comment within its chunk", () => {
  const bytes = aiff();
  expect(probeAudio(bytes).tags).toEqual({ comment: "note" });
  new DataView(bytes.buffer).setUint16(bytes.length - 6, 100);
  expect(() => probeAudio(bytes)).toThrow(/comment/i);
});

it.each(["alaw", "ALAW", "ulaw", "ULAW"])("inspects AIFC %s with 16-bit COMM precision and 8-bit stored samples", (compression) => {
  const original = aiff(compression);
  // Four compressed frames need four bytes, despite COMM's decoded precision.
  const bytes = join([original.subarray(0, 64), original.subarray(68)]);
  const view = new DataView(bytes.buffer);
  view.setUint32(4, bytes.length - 8);
  view.setUint32(48, 12);
  expect(probeAudio(bytes).streams[0]).toMatchObject({
    codec: compression.toLowerCase() === "alaw" ? "pcm_alaw" : "pcm_mulaw",
    bitsPerSample: 8, samples: 4, sampleRate: 8000
  });
});
it.each([[1, "pcm_mulaw"], [27, "pcm_alaw"]])("preserves AU companded encoding %i", (encoding, codec) => {
  expect(probeAudio(au(Number(encoding))).streams[0]).toMatchObject({ codec, samples: 8, bitsPerSample: 8 });
});

it.each([
  ["  Hello world  \0\0\0", "  Hello world  "],
  ["  \0padding", "  "],
  ["First\n\0\0", "First"],
  ["\0\0\0\0", ""],
  ["", ""]
])("preserves AU annotation spaces before the terminator in %j", (annotation, comment) => {
  const bytes = join([
    ascii(".snd"), uint32(24 + annotation.length), uint32(1600),
    uint32(3), uint32(8000), uint32(1), ascii(annotation), new Uint8Array(1600)
  ]);
  expect(probeAudio(bytes).tags).toEqual(comment ? { comment } : {});
});
