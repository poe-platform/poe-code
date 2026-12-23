import { Reader, cleanText, duration } from "./binary.js";
import type { AudioAst, AudioNode, AudioTags, AudioStream } from "./types.js";

export function parseAiff(bytes: Uint8Array): AudioAst {
  const r = new Reader(bytes);
  const form = r.text(8, 4);
  if (form !== "AIFF" && form !== "AIFC") throw new Error("Unsupported AIFF form");
  const declaredEnd = r.u32(4) + 8;
  const end = Math.min(declaredEnd, bytes.length);
  if (end < 12) throw new Error("Short AIFF FORM");
  const nodes: AudioNode[] = [];
  const tags: AudioTags = {};
  let stream: AudioStream | undefined;
  let soundBytes: number | undefined;
  let streaming = false;
  for (let offset = 12; offset < end;) {
    if (end - offset < 8) throw new Error("Short AIFF chunk header");
    const type = r.text(offset, 4), start = offset + 8;
    let size = r.u32(offset + 4);
    // SoX's non-seekable writer declares 0x7f000000 sound bytes. Only the
    // matching FORM/SSND pair permits EOF; metadata retains COMM's frame count.
    if (type === "SSND" && size === 0x7f000008 && declaredEnd === start + size && declaredEnd > end) {
      streaming = true;
      size = end - start;
    }
    if (size + (streaming ? 0 : size % 2) > end - start) throw new Error("AIFF chunk exceeds FORM bounds");
    nodes.push({ type, offset, size: size + 8, data: r.slice(start, size) });
    if (type === "COMM") {
      if (stream || size < (form === "AIFC" ? 22 : 18)) throw new Error("Invalid AIFF COMM");
      const channels = r.u16(start), samples = r.u32(start + 2), bits = r.u16(start + 6);
      const exponent = r.u16(start + 8), mantissa = r.u64(start + 10);
      const sampleRate = Number(mantissa) * 2 ** (exponent - 16383 - 63);
      if (exponent & 0x8000 || exponent === 0x7fff) throw new Error("Invalid AIFF sample rate");
      const compression = form === "AIFC" ? r.text(start + 18, 4) : "NONE";
      const float = ["fl32", "FL32", "fl64", "FL64"].includes(compression);
      const companded = ["alaw", "ALAW", "ulaw", "ULAW"].includes(compression);
      if (!["NONE", "twos", "sowt"].includes(compression) && !float && !companded)
        throw new Error("Unsupported AIFF encoding");
      if (!channels || !bits || (float ? bits !== Number(compression.slice(2)) : bits > 32))
        throw new Error("Invalid AIFF sample layout");
      const seconds = duration(samples, sampleRate);
      const storedBits = companded ? 8 : bits;
      const codec = companded ? compression.toLowerCase() === "alaw" ? "pcm_alaw" : "pcm_mulaw" : float ? "pcm_float" : "pcm";
      stream = { codec, channels, sampleRate,
        bitsPerSample: storedBits, samples, duration: seconds, bitrate: sampleRate * channels * Math.ceil(storedBits / 8) * 8 };
    } else if (type === "SSND") {
      if (soundBytes !== undefined || size < 8) throw new Error("Invalid AIFF SSND");
      const skip = r.u32(start);
      if (skip > size - 8) throw new Error("AIFF sound offset exceeds chunk");
      soundBytes = size - 8 - skip;
    } else if (type === "COMT") {
      if (size < 2) throw new Error("Short AIFF comment count");
      const count = r.u16(start);
      let pos = start + 2;
      for (let i = 0; i < count; i++) {
        if (start + size - pos < 8) throw new Error("Short AIFF comment");
        const length = r.u16(pos + 6);
        if (length + length % 2 > start + size - pos - 8) throw new Error("AIFF comment exceeds chunk");
        const comment = cleanText(r.text(pos + 8, length));
        tags.comment = tags.comment ? tags.comment + "\n" + comment : comment;
        pos += 8 + length + length % 2;
      }
    } else {
      const tag = { NAME: "title", AUTH: "artist", ANNO: "comment", "(c) ": "copyright" }[type];
      if (tag) tags[tag] = cleanText(r.text(start, size));
    }
    offset = start + size + size % 2;
  }
  if (!streaming) r.check(0, declaredEnd);
  if (!stream || soundBytes === undefined) throw new Error("AIFF requires COMM and SSND");
  if (!streaming && stream.samples * stream.channels * Math.ceil(stream.bitsPerSample! / 8) > soundBytes)
    throw new Error("Truncated AIFF samples");
  return { format: "aiff", data: bytes, nodes, tags, pictures: [], streams: [stream],
    duration: stream.duration, bitrate: stream.duration ? bytes.length * 8 / stream.duration : 0 };
}

export function parseAu(bytes: Uint8Array): AudioAst {
  const r = new Reader(bytes);
  const start = r.u32(4), declaredSize = r.u32(8), encoding = r.u32(12);
  const sampleRate = r.u32(16), channels = r.u32(20);
  if (start < 24 || start > bytes.length) throw new Error("Invalid AU data offset");
  const size = declaredSize === 0xffffffff ? bytes.length - start : declaredSize;
  r.check(start, size);
  const bits = ({ 1: 8, 2: 8, 3: 16, 4: 24, 5: 32, 6: 32, 7: 64, 27: 8 } as Record<number, number>)[encoding];
  if (!bits) throw new Error("Unsupported AU encoding");
  const align = channels * bits / 8;
  if (!channels || size % align) throw new Error("Invalid AU sample layout");
  const samples = size / align, seconds = duration(samples, sampleRate);
  const codec = encoding === 1 ? "pcm_mulaw" : encoding === 27 ? "pcm_alaw" : encoding >= 6 ? "pcm_float" : "pcm";
  let comment = r.text(24, start - 24).split("\0", 1)[0]!;
  while (comment.endsWith("\n")) comment = comment.slice(0, -1);
  return { format: "au", data: bytes,
    nodes: [{ type: "HEADER", offset: 0, size: start, data: r.slice(0, start) },
      { type: "DATA", offset: start, size, data: r.slice(start, size) }],
    tags: comment ? { comment } : {}, pictures: [],
    streams: [{ codec, sampleRate, channels, bitsPerSample: bits, samples, duration: seconds, bitrate: sampleRate * align * 8 }],
    duration: seconds, bitrate: seconds ? bytes.length * 8 / seconds : 0 };
}
