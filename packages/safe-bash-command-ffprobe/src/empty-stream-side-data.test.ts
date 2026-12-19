import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe, formatFfprobeResultChunks } from "./media.js";

// Recorded FFprobe 5.1.4 results, matching n7.0.2 stream side-data section emission.
it.each([
  { file: "stereo-left_right", entries: "stream=index", stream: { index: 0, side_data_list: [{}] } },
  { file: "projection-cube", entries: "stream=index:stream_tags=stereo_mode", stream: { index: 0, tags: {}, side_data_list: [{}] } },
  { file: "stereo-left_right", entries: "stream=index:stream_tags=stereo_mode", stream: { index: 0, tags: { stereo_mode: "left_right" }, side_data_list: [{}] } },
  { file: "stereo-left_right", entries: "stream=index:stream_side_data=", stream: { index: 0, side_data_list: [{}] } },
  { file: "projection-flat", entries: "stream=index", stream: { index: 0 } },
  { file: "projection-cube", entries: "stream=index:stream_side_data=projection", stream: { index: 0, side_data_list: [{ projection: "cubemap" }] } }
])("preserves side-data sections for $file with $entries", async ({ file, entries, stream }) => {
  const bytes = readFileSync(new URL(`./fixtures/mp4-ast/${file}.mkv`, import.meta.url));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/in.mkv", bytes);
  const args = ["-v", "error", "-select_streams", "v", "-show_entries", entries, "-of", "json", "/in.mkv"];
  let output = "", diagnostic = "";
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: bytes.length, maxMemoryBytes: 4 * 1024 * 1024, maxOutputBytes: 8192, maxCpuMs: 1000
  } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0);
  expect(diagnostic).toBe("");
  expect(JSON.parse(output).streams).toEqual([stream]);
});

it("preserves empty stream side data through the synchronous command", () => {
  const bytes = readFileSync(new URL("./fixtures/mp4-ast/stereo-left_right.mkv", import.meta.url));
  const output = evalSyncFfprobe(undefined, ["-show_entries", "stream=index", "-of", "json", "/in.mkv"], () => bytes);
  expect(JSON.parse(output!).streams).toEqual([{ index: 0, side_data_list: [{}] }]);
});

it("keeps every coded side-data row when JSON selects no side-data fields", () => {
  const output = [...formatFfprobeResultChunks({ streams: [{
    index: 0, codec_type: "video", codec_tag_string: "avc1", codec_tag: "0x31637661",
    r_frame_rate: "1/1", avg_frame_rate: "1/1", time_base: "1/1", disposition: {},
    side_data_list: [{ side_data_type: "Replay Gain" }, { side_data_type: "Display Matrix", rotation: 90 }]
  }], chapters: [] }, {
    showEntries: "stream=index", printFormat: "json", showStreams: false, showFormat: false,
    showPackets: false, showFrames: false, showChapters: false, showPrograms: false
  })].join("");
  expect(JSON.parse(output).streams).toEqual([{ index: 0, side_data_list: [{}, {}] }]);
});
