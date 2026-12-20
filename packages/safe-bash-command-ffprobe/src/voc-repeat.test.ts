import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 packets/frames, with FFmpeg n7.1 duration field names.
const repeat = "437265617469766520566f6963652046696c651a1a0014011f11060200000200011200008300000102030405060708090a0b0c0d0e0f07000000";
const entries = "stream=codec_name,sample_rate,channels,nb_read_packets,nb_read_frames:packet=pts,duration,pos,size:frame=pts,pkt_pos,pkt_size,nb_samples,pkt_duration,pkt_duration_time,duration,duration_time";
const expected = {
  packets_and_frames: [
    { type: "packet", pts: 0, duration: 16, size: "16", pos: "38" },
    { type: "frame", pts: 0, pkt_pos: "38", pkt_size: "16", nb_samples: 16, duration: 16, duration_time: "0.002000" }
  ],
  programs: [], stream_groups: [],
  streams: [{ codec_name: "pcm_u8", sample_rate: "8000", channels: 1, nb_read_frames: "1", nb_read_packets: "1" }]
};

for (const tail of ["00", "02080000202122232425262700"]) for (const explicit of [false, true]) {
  it(`probes VOC repeats once, tail=${tail}, forced=${explicit}`, async () => {
    const bytes = Buffer.from(repeat + tail, "hex"), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in.voc", bytes);
      const args = ["-v", "error", ...(explicit ? ["-f", "voc"] : []), "-count_packets", "-count_frames", "-show_entries", entries, "-of", "json", "/in.voc"];
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: bytes.length, maxOutputBytes: 8192, maxMemoryBytes: 8388608, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual(expected);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(expected);
    } finally { await fs.destroy(); }
  });
}
