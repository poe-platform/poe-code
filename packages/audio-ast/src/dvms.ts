import { Reader, duration } from "./binary.js";
import type { AudioAst } from "./types.js";

export function parseDvms(bytes: Uint8Array): AudioAst {
  const reader = new Reader(bytes);
  reader.check(0, 120);
  // SoX 14.4.2 preserves the DVMS checksum bug: byte 117 is excluded.
  let checksum = 0;
  for (let offset = 0; offset < 117; offset++) checksum += bytes[offset]!;
  if (checksum !== reader.u16(118, true)) throw new Error("Invalid DVMS header checksum");
  const bitRate = reader.u16(30, true) * 100;
  if (bitRate !== 16000 && bitRate !== 32000) throw new Error("Unsupported DVMS bit rate");
  const size = reader.u32(26, true);
  reader.check(120, size);
  const sampleRate = 8000;
  const samples = (bytes.length - 120) * 8 * sampleRate / bitRate;
  const seconds = duration(samples, sampleRate);
  return {
    format: "dvms", data: bytes,
    nodes: [
      { type: "HEADER", offset: 0, size: 120, data: reader.slice(0, 120) },
      { type: "DATA", offset: 120, size: bytes.length - 120, data: bytes.subarray(120) }
    ],
    tags: {}, pictures: [],
    streams: [{ codec: "cvsd", sampleRate, channels: 1, bitsPerSample: 1,
      samples, duration: seconds, bitrate: bitRate }],
    duration: seconds, bitrate: seconds ? bytes.length * 8 / seconds : 0
  };
}
