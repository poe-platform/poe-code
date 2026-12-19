import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 5.1.4 WASM results with real descriptor-0 input.
// Three complete frames, optionally followed by five bytes of a fourth packet.
for (const [pixelFormat, size, frameBytes, bitRate, tailBitRate] of [
  ["rgb24", "3x2", 18, "720", "786"],
  ["yuv420p", "3x3", 17, "680", "746"]] as const) {
  for (const tail of [0, 5]) for (const input of ["pipe:0", "-", "/in.raw"]) {
    it(`preserves rawvideo timing for ${pixelFormat}, tail=${tail}, input=${input}`, async () => {
      const bytes = Uint8Array.from({ length: frameBytes * 3 + tail }, (_, index) => (index * 53 + 7) % 256);
      const pipe = input !== "/in.raw";
      const fs = createMemoryFuseFileSystem();
      try {
        if (!pipe) await writeFuseFile(fs, input, bytes);
        const args = ["-v", "error", "-f", "rawvideo", "-video_size", size,
          "-pixel_format", pixelFormat, "-framerate", "5", "-count_frames", "-count_packets",
          "-show_entries", "stream=start_pts,start_time,duration_ts,duration,bit_rate,nb_read_frames,nb_read_packets:format=start_time,duration,size,bit_rate",
          "-of", "json", input];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () {
            if (pipe) for (let offset = 0; offset < bytes.length; offset += 7) yield bytes.subarray(offset, offset + 7);
          })(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        const expected = {
          programs: [], stream_groups: [],
          streams: [{ start_pts: 0, start_time: "0.000000", bit_rate: bitRate,
            nb_read_frames: "3", nb_read_packets: tail ? "4" : "3",
            ...(!pipe ? { duration_ts: 3, duration: "0.600000" } : {}) }],
          format: { start_time: "0.000000", bit_rate: !pipe && tail ? tailBitRate : bitRate,
            ...(!pipe ? { duration: "0.600000", size: String(bytes.length) } : {}) }
        };
        expect(result.exitCode, stderr).toBe(0);
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toEqual(expected);
        if (input === "-") expect(JSON.parse(evalSyncFfprobe(bytes, args)!)).toEqual(expected);
      } finally {
        await fs.destroy();
      }
    });
  }
}
