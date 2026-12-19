import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Recorded @ffmpeg/core 0.12.10 results for the unchanged Matroska fixture.
// Subtitle frames use microseconds, while their packets use milliseconds.
const bytes = readFileSync(new URL("./fixtures/mp4-ast/attachments.mkv", import.meta.url));
const cue = { media_type: "subtitle", pts: 100000, pts_time: "0.100000", format: 1,
  start_display_time: 0, end_display_time: 300, num_rects: 1 };
for (const [interval, selector, frames, counts] of [
  ["%+#3", "", [{ stream_index: 0, pts: 0 }, { stream_index: 1, pts: 0 }, cue], [1, 1, 1, 0]],
  ["0.25%+#3", "", [cue, { stream_index: 0, pts: 128 }, { stream_index: 1, pts: 128 }], [1, 1, 1, 0]],
  ["%+0.128", "", [{ stream_index: 0, pts: 0 }, { stream_index: 1, pts: 0 }, cue], [1, 1, 1, 0]],
  ["%+#3", "s", [cue], [1]],
  ["0.25%+#3", "s", [cue], [1]],
  ["0%+#1,0%+#1", "s", [cue, cue], [2]],
  ["%+0.128", "s", [cue], [1]],
  ["%+#0", "s", [], [0]],
] as const) for (const show of [true, false]) it(`retains SubRip interval frames and counts: ${interval}, selector=${selector}, show=${show}`, async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/tracks.mkv", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: 33089, maxOutputBytes: 8192, maxMemoryBytes: 2097152, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments(["-v", "error", "-read_intervals", interval,
      ...(selector ? ["-select_streams", selector] : []), "-count_frames", "-show_entries",
      `${show ? "frame:subtitle:" : ""}stream=index,nb_read_frames`, "-of", "json", "/tracks.mkv"]),
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  const output = JSON.parse(stdout);
  expect(output).toEqual({ programs: [], stream_groups: [],
    ...(show ? { frames: expect.arrayContaining(frames.map(frame => expect.objectContaining(frame))) } : {}),
    streams: counts.map((count, index) => ({ index: selector ? 2 : index, ...(count ? { nb_read_frames: String(count) } : {}) }))
  });
  if (show) {
    expect(output.frames).toHaveLength(frames.length);
    expect(output.frames.filter((frame: { media_type: string }) => frame.media_type === "subtitle"))
      .toEqual(frames.filter(frame => "media_type" in frame));
  }
  expect(await readFuseFile(fs, "/tracks.mkv")).toEqual(new Uint8Array(bytes));
});
