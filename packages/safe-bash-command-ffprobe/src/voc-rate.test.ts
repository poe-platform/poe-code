import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 packet/frame values; n7.1 duration field names.
for (const { hex, codec, samples, positions } of [
  { codec: "pcm_u8", hex: "437265617469766520566f6963652046696c651a1a0014011f11011200008300000102030405060708090a0b0c0d0e0f010a00009c00202122232425262700", samples: [16, 8], positions: [32, 54] },
  { codec: "pcm_s16le", hex: "437265617469766520566f6963652046696c651a1a0014011f11091c0000401f00001001040000000000000102030405060708090a0b0c0d0e0f09140000803e00001001040000000000202122232425262700", samples: [8, 4], positions: [42, 74] }
]) for (const explicit of [false, true]) {
  it(`keeps the initial VOC rate for ${codec}, forced=${explicit}`, async () => {
    const bytes = Buffer.from(hex, "hex");
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.voc", bytes);
      const args = ["-v", "error", ...(explicit ? ["-f", "voc"] : []), "-count_packets", "-count_frames", "-show_entries",
        "stream=codec_name,sample_rate,channels,time_base,nb_read_frames,nb_read_packets:packet=pts,duration,pos,size:frame=pts,duration,pkt_pos,pkt_size,nb_samples", "-of", "json", "/in.voc"];
      const expected = {
        programs: [], stream_groups: [],
        streams: [{ codec_name: codec, sample_rate: "8000", channels: 1, time_base: "1/8000", nb_read_frames: "2", nb_read_packets: "2" }],
        packets_and_frames: samples.flatMap((duration, index) => [
          { type: "packet", pts: index ? samples[0] : 0, duration, pos: String(positions[index]), size: String(index ? 8 : 16) },
          { type: "frame", pts: index ? samples[0] : 0, duration, nb_samples: duration, pkt_pos: String(positions[index]), pkt_size: String(index ? 8 : 16) }
        ])
      };
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: { maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000 } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally { await fs.destroy(); }
  });
}
