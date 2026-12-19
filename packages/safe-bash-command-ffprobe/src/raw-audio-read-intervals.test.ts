import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded FFprobe n7.0.2 results: raw PCM seeks round to the nearest sample.
for (const [format, width] of [["u8", 1], ["s16le", 2], ["f32le", 4]] as const) {
  for (const [samples, interval, starts] of [
    [640, "0.001%+#1", [44]],
    [640, "0.01%+#1", [441]],
    [640, "0%+#1", [0]],
    [9000, "%", [0, 4096, 8192]],
    [9000, "0.01%", [441, 4537, 8633]],
    [640, "1%+#1", []]
  ] as const) for (const frames of [false, true]) {
    it(`seeks ${format} ${samples} samples at ${interval}, frames=${frames}`, async () => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.raw", new Uint8Array(samples * width));
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits: {
        maxInputBytes: samples * width, maxOutputBytes: 4096,
        maxMemoryBytes: 1024 * 1024, maxCpuMs: 1000
      } }).execute({
        command: "ffprobe", ...createCommandArguments(["-v", "error", "-f", format,
          "-read_intervals", interval, "-show_entries", frames
            ? "frame=pts,pkt_pos,pkt_size,nb_samples:stream=nb_read_frames"
            : "packet=pts,pos,size,duration:stream=nb_read_packets",
          frames ? "-count_frames" : "-count_packets", "-of", "json", "/input.raw"]),
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: (async function* () {})(),
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(JSON.parse(output)).toEqual({
        programs: [], stream_groups: [],
        [frames ? "frames" : "packets"]: starts.map(pts => ({
          pts, [frames ? "pkt_pos" : "pos"]: String(pts * width),
          [frames ? "pkt_size" : "size"]: String(Math.min(4096, samples - pts) * width),
          [frames ? "nb_samples" : "duration"]: Math.min(4096, samples - pts)
        })),
        streams: [starts.length ? { [frames ? "nb_read_frames" : "nb_read_packets"]: String(starts.length) } : {}]
      });
    });
  }
}
