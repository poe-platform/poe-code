import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

test("bundled MP4 copy retains the final delayed AAC frame", async t => {
  const fixtures = JSON.parse(gunzipSync(readFileSync(new URL(
    "../../safe-bash-command-ffmpeg-wasm/src/fixtures/mp4-copy-timing.json.gz", import.meta.url))).toString());
  const fixture = fixtures.find((entry: { name: string }) => entry.name === "0.125/second");
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  let stdout = "", stderr = "";
  const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const copied = await createFfmpegCommand().execute({ ...context, command: "ffmpeg", args: fixture.args });
  assert.equal(copied.exitCode, 0, stderr);
  const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
    args: ["-show_entries", "stream=start_pts,duration_ts", "-of", "json", "/out"] });
  assert.equal(probe.exitCode, 0, stderr);
  assert.deepEqual(JSON.parse(stdout).streams, [{ start_pts: 976, duration_ts: 9216 }]);
});
