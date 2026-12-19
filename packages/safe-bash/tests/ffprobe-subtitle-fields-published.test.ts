import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

const input = readFileSync(new URL("../../safe-bash-command-ffprobe/src/fixtures/mp4-ast/attachments.mkv", import.meta.url));
const subtitle = { media_type: "subtitle", pts: 100000, pts_time: "0.100000", format: 1,
  start_display_time: 0, end_display_time: 300, num_rects: 1 };

for (const [entries, cue] of [
  ["frame=stream_index,pts:subtitle=pts,media_type", { media_type: "subtitle", pts: 100000 }],
  ["frame=stream_index,pts", {}],
  ["frame=stream_index,pts:subtitle=", {}],
  ["frame=stream_index,pts:subtitle", subtitle],
  ["frames", subtitle]
] as const) test(`bundled ffprobe projects subtitle fields independently: ${entries}`, async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/tracks.mkv", input);
  let output = "", diagnostic = "", reserved = 0;
  const result = await createFfprobeCommand({ limits: {
    maxInputBytes: 33089, maxOutputBytes: 8192
  } }).execute({
    command: "ffprobe", args: ["-v", "error", "-select_streams", "s", "-count_frames", "-show_entries",
      `${entries}:stream=index,nb_read_frames`, "-of", "json", "/tracks.mkv"],
    cwd: "/", env: {}, fs, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  assert.equal(result.exitCode, 0, diagnostic);
  const probe = JSON.parse(output);
  assert.deepEqual(probe.frames, [cue]);
  assert.deepEqual(probe.streams, [{ index: 2, nb_read_frames: "1" }]);
  assert.equal(reserved, 0);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/tracks.mkv")), input);
});
