import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

const bytes = readFileSync(new URL("./fixtures/mp4-ast/attachments.mkv", import.meta.url));
// Recorded @ffmpeg/core 0.12.10 output for the unchanged fixture.
for (const [entries, cue] of [
  ["frame=stream_index,pts:subtitle=pts,media_type", { media_type: "subtitle", pts: 100000 }],
  ["frame=stream_index,pts", {}],
  ["frame=stream_index,pts:subtitle=", {}],
  ["frame=stream_index,pts:subtitle", { media_type: "subtitle", pts: 100000, pts_time: "0.100000",
    format: 1, start_display_time: 0, end_display_time: 300, num_rects: 1 }]
] as const) it(`uses independent subtitle fields for ${entries}`, async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/tracks.mkv", bytes);
  let output = "", diagnostic = "";
  const args = ["-v", "error", "-select_streams", "s", "-count_frames", "-show_entries",
    `${entries}:stream=index,nb_read_frames`, "-of", "json", "/tracks.mkv"];
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: 33089, maxOutputBytes: 8192, maxMemoryBytes: 2097152, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(JSON.parse(output)).toEqual({ frames: [cue], programs: [], stream_groups: [],
    streams: [{ index: 2, nb_read_frames: "1" }] });
});

it("shares subtitle projection with synchronous probing", () => {
  const output = evalSyncFfprobe(undefined, ["-v", "error", "-select_streams", "s", "-show_entries",
    "frame=stream_index,pts:subtitle=pts,media_type", "-of", "json", "/tracks.mkv"], () => bytes);
  expect(JSON.parse(output!)).toEqual({ frames: [{ media_type: "subtitle", pts: 100000 }] });
});
