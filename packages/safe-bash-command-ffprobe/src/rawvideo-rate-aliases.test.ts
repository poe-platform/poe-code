import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// FFmpeg libavutil/parseutils.c video_rate_abbrs and recorded RGB24 frame fields.
const rates = [
  ["pal", "25/1", "1/25"],
  ["qpal", "25/1", "1/25"],
  ["spal", "25/1", "1/25"],
  ["ntsc", "30000/1001", "1001/30000"],
  ["qntsc", "30000/1001", "1001/30000"],
  ["sntsc", "30000/1001", "1001/30000"],
  ["film", "24/1", "1/24"],
  ["ntsc-film", "24000/1001", "1001/24000"],
  ["25", "25/1", "1/25"],
  ["51/2", "51/2", "2/51"],
  ["30000/1001", "30000/1001", "1001/30000"]
] as const;

for (const pipe of [false, true]) {
  it.each(rates)(`probes rawvideo rate %s (pipe=${pipe})`, async (rate, frameRate, timeBase) => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const [size, frameBytes, count, tail] of [["1x1", 3, 1, 0], ["4x3", 36, 4, 1]] as const) {
        const bytes = new Uint8Array(frameBytes * count + tail);
        if (!pipe) await writeFuseFile(fs, "/video", bytes);
        const args = ["-v", "error", "-f", "rawvideo", "-video_size", size, "-pixel_format", "rgb24",
          "-framerate", rate, "-count_frames", "-show_entries",
          "stream=time_base,r_frame_rate,nb_read_frames:frame=pict_type,key_frame,pts,pkt_pos,pkt_size",
          "-of", "json", pipe ? "-" : "/video"];
        let stdout = "", stderr = "";
        const result = await createFfprobeCommand().execute({
          command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
          signal: new AbortController().signal,
          stdin: (async function* () { if (pipe) yield bytes; })(),
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
        });
        expect(result.exitCode, stderr).toBe(0);
        const expected = {
          streams: [{ r_frame_rate: frameRate, time_base: timeBase, nb_read_frames: String(count) }],
          frames: Array.from({ length: count }, (_, pts) => ({
            pict_type: "I", key_frame: 1, pts, pkt_pos: String(pts * frameBytes), pkt_size: String(frameBytes)
          }))
        };
        expect(JSON.parse(stdout)).toMatchObject(expected);
        if (pipe && rate === "ntsc-film") expect(JSON.parse(evalSyncFfprobe(bytes, args)!)).toMatchObject(expected);
      }
    } finally {
      await fs.destroy();
    }
  });
}

it.each(["unknown", "PAL", "toString", "__proto__", "0", "-25", "0/1", "1/0", "25/-1"])(
  "rejects invalid rawvideo rate %s", rate => {
    expect(evalSyncFfprobe(new Uint8Array(3), ["-f", "rawvideo", "-video_size", "1x1",
      "-pixel_format", "rgb24", "-framerate", rate, "-show_streams", "-of", "json", "-"])).toBeUndefined();
  }
);
