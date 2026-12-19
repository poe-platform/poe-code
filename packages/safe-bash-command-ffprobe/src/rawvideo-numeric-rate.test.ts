import { expect, it } from "vitest";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { probeRawVideo } from "./rawvideo.js";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFprobe numeric rates; raw RGB packets retain one tick per complete frame.
for (const pipe of [false, true]) {
  it.each([
    ["25.5", "51/2", "2/51", "1x1", 3, 1, 0],
    ["12.5", "25/2", "2/25", "4x3", 36, 4, 1],
    ["0.5", "1/2", "2/1", "1x1", 3, 4, 1],
    ["25:1", "25/1", "1/25", "4x3", 36, 1, 0],
    ["25", "25/1", "1/25", "1x1", 3, 1, 1],
    ["51/2", "51/2", "2/51", "4x3", 36, 4, 0],
    ["30000/1001", "30000/1001", "1001/30000", "1x1", 3, 4, 0]
  ] as const)(`accepts rawvideo numeric rate %s (pipe=${pipe})`, async (rate, reducedRate, timeBase, size, frameBytes, count, tail) => {
    const bytes = new Uint8Array(frameBytes * count + tail).fill(42);
    const fs = createMemoryFuseFileSystem();
    if (!pipe) await writeFuseFile(fs, "/video", bytes);
    const args = ["-v", "error", "-f", "rawvideo", "-video_size", size, "-pixel_format", "rgb24",
      "-framerate", rate, "-count_frames", "-show_entries",
      "stream=time_base,r_frame_rate,nb_read_frames:frame=pict_type,key_frame,pts,pkt_pos,pkt_size", "-of", "json", pipe ? "-" : "/video"];
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand().execute({
      command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () { if (pipe) yield bytes; })(),
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
    });
    await fs.destroy();
    expect(result.exitCode, stderr).toBe(0);
    const expected = {
      streams: [{ r_frame_rate: reducedRate, time_base: timeBase, nb_read_frames: String(count) }],
      frames: Array.from({ length: count }, (_, pts) => ({
        pict_type: "I", key_frame: 1, pts, pkt_pos: String(pts * frameBytes), pkt_size: String(frameBytes)
      }))
    };
    expect(JSON.parse(stdout)).toMatchObject(expected);
    expect(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!)).toMatchObject(expected);
  });
}

it.each([
  ["29.97", "2997/100"], [".5", "1/2"], ["2.55e1", "51/2"], ["50:2", "25/1"],
  ["0.3333333333333333", "1/3"], ["0.0000001", "1/10000000"],
  ["29.97002997", "30000/1001"], ["1e-7", "1/10000000"], ["1001001", "1001000/1"]
])("reduces numeric rate %s to a bounded rational", (rate, expected) => {
  const output = evalSyncFfprobe(new Uint8Array(3), ["-f", "rawvideo", "-video_size", "1x1",
    "-pixel_format", "rgb24", "-framerate", rate, "-show_entries", "stream=r_frame_rate", "-of", "json", "-"]);
  expect(JSON.parse(output!).streams).toEqual([{ r_frame_rate: expected }]);
});

it.each(["0", "0.0", "-0.5", "0:1", "1:0", "-25:1", "25:-1", "-25:-1", "1/2/3",
  "1:2:3", "1/2:3", "NaN", "Infinity", "1e309", "1e-100", "0x19", "25+1", "sin(1)", ".", "", "1".repeat(129)])(
  "rejects invalid rawvideo rate %s", rate => {
    expect(() => probeRawVideo(new Uint8Array(3), "/video", "1x1", "rgb24", rate, new MediaBudgetTracker())).toThrow();
  }
);
