import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe 7.0.2 output: 4,224 PCM samples, 8 kHz mono s16le.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Buffer.from(Array.from({ length: 256 * 33 }, (_, index) => index % 256))
]);
const frames = Array.from({ length: 9 }, (_, index) => ({
  media_type: "audio", stream_index: 0, key_frame: 1,
  pts: index * 512, pts_time: (index * 0.064).toFixed(6),
  pkt_dts: index * 512, pkt_dts_time: (index * 0.064).toFixed(6),
  best_effort_timestamp: index * 512, best_effort_timestamp_time: (index * 0.064).toFixed(6),
  duration: index === 8 ? 128 : 512, duration_time: index === 8 ? "0.016000" : "0.064000",
  pkt_pos: String(44 + index * 1024), pkt_size: index === 8 ? "256" : "1024",
  sample_fmt: "s16", nb_samples: index === 8 ? 128 : 512, channels: 1
}));

it.each([
  { options: ["-show_entries", "frame=nb_samples", "-show_frames"], expected: frames },
  { options: ["-show_frames", "-show_entries", "frame=nb_samples"], expected: frames.map(({ nb_samples }) => ({ nb_samples })) },
  { options: ["-show_entries", "frame=nb_samples", "-show_entries", "frame=pts"], expected: frames.map(({ pts, nb_samples }) => ({ pts, nb_samples })) }
])("applies frame selection in argument order: $options", async ({ options, expected }) => {
  const args = ["-v", "error", "-of", "json", ...options, "/in"];
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    expect(result.exitCode, stderr).toBe(0);
    expect(stderr).toBe("");
    expect(JSON.parse(stdout)).toEqual({ frames: expected });
    expect(JSON.parse(evalSyncFfprobe(undefined, args, () => input)!)).toEqual({ frames: expected });
  } finally { await fs.destroy(); }
});
