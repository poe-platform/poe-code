import { Reader } from "./binary.js";
import type { AudioAst, AudioNode, AudioStream } from "./types.js";

export function parseVoc(bytes: Uint8Array): AudioAst {
  const r = new Reader(bytes);
  if (r.text(0, 20) !== "Creative Voice File\x1a") throw new Error("Invalid VOC header");
  let offset = r.u16(20, true);
  if (offset < 26 || offset > bytes.length) throw new Error("Invalid VOC data offset");
  const nodes: AudioNode[] = [];
  let stream: AudioStream | undefined;
  let extended: { sampleRate: number; channels: number } | undefined;
  while (offset < bytes.length && !stream) {
    const type = r.u8(offset);
    if (!type) break;
    const size = r.u24(offset + 1, true), start = offset + 4;
    const data = r.slice(start, size), block = new Reader(data);
    nodes.push({ type: String(type), offset, size: size + 4, data });
    if (type === 8) {
      if (size !== 4 || block.u8(3) > 1) throw new Error("Invalid VOC extended block");
      const channels = block.u8(3) + 1;
      extended = { sampleRate: 256000000 / (65536 - block.u16(0, true)) / channels, channels };
    } else if (type === 1 || type === 9) {
      let encoding: number, sampleRate: number, channels: number;
      if (type === 1) {
        sampleRate = extended?.sampleRate ?? 1000000 / (256 - block.u8(0));
        channels = extended?.channels ?? 1;
        encoding = block.u8(1);
      } else {
        block.check(0, 12);
        sampleRate = block.u32(0, true); channels = block.u8(5); encoding = block.u16(6, true);
      }
      const layout = ({
        0: ["pcm_u8", 8], 1: ["adpcm_sbpro_4", 4], 2: ["adpcm_sbpro_3", 3], 3: ["adpcm_sbpro_2", 2],
        4: ["pcm", 16], 6: ["pcm_alaw", 8], 7: ["pcm_mulaw", 8], 512: ["adpcm_ct", 4]
      } as Record<number, readonly [string, number]>)[encoding];
      if (!layout) throw new Error("Unsupported VOC encoding");
      if (!sampleRate || !channels) throw new Error("Invalid VOC sample layout");
      // Like SoX, inspection exposes an unknown length: VOC can contain loops
      // and changing layouts. Never expand or decode the sound blocks here.
      // Stop at the first sound block, as SoX's PCM16 writer undercounts its
      // type 9 payload by eight bytes; those samples are not another header.
      stream = { codec: layout[0], bitsPerSample: layout[1], sampleRate, channels, samples: 0, duration: 0, bitrate: 0 };
    }
    offset = start + size;
  }
  if (!stream) throw new Error("VOC requires a sound block");
  return { format: "voc", data: bytes, nodes, streams: [stream], tags: {}, pictures: [], duration: 0, bitrate: 0 };
}
