import { Reader, duration } from "./binary.js";
import type { AudioAst } from "./types.js";

export function parseSampleVision(bytes: Uint8Array): AudioAst {
  const r = new Reader(bytes);
  if (r.text(0, 18) !== "SOUND SAMPLE DATA " || r.text(18, 4) !== "2.1 ")
    throw new Error("Unsupported SampleVision header");
  const samples = r.u32(112, true);
  const size = samples * 2, trailer = 116 + size;
  // Reserved word, eight 11-byte loops, eight 14-byte markers, MIDI note,
  // sample rate, SMPTE offset and cycle size. PCM is always mono signed 16-bit.
  r.check(trailer, 215);
  const sampleRate = r.u32(trailer + 203, true);
  const seconds = duration(samples, sampleRate);
  function text(offset: number, length: number): string {
    // SoX removes only trailing space padding, then honors the C terminator.
    while (length && r.u8(offset + length - 1) === 32) length--;
    return r.text(offset, length).split("\0", 1)[0]!;
  }
  return {
    format: "smp", data: bytes,
    nodes: [
      { type: "HEADER", offset: 0, size: 116, data: r.slice(0, 116) },
      { type: "DATA", offset: 116, size, data: r.slice(116, size) },
      { type: "TRAILER", offset: trailer, size: 215, data: r.slice(trailer, 215) }
    ],
    tags: { comment: `${text(82, 30)}: ${text(22, 60)}` }, pictures: [],
    streams: [{ codec: "pcm", sampleRate, channels: 1, bitsPerSample: 16,
      samples, duration: seconds, bitrate: sampleRate * 16 }],
    duration: seconds, bitrate: seconds ? bytes.length * 8 / seconds : 0
  };
}
