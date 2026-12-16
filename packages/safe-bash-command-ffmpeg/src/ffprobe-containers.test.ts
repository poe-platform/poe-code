import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommands } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

it("the combined media commands use the published ASF-capable ffprobe", async () => {
  // FFmpeg 7.0.2, 0.12 seconds of WMV2 video and WMA2 audio.
  const bytes = readFileSync(new URL("./fixtures/probe-wmv.asf", import.meta.url));
  const volume = Volume.fromJSON({ "/clip.asf": bytes });
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await executeWithVolume(createFfmpegCommands().ffprobe, {
    command: "ffprobe", args: ["-v", "error", "-show_entries", "stream=codec_name", "-of", "json", "/clip.asf"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes); } },
    stderr: { async write(bytes) { stderr.push(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.deepEqual(stderr, []);
  assert.deepEqual(JSON.parse(Buffer.concat(stdout).toString()).streams, [{ codec_name: "wmv2" }, { codec_name: "wmav2" }]);
  assert.deepEqual(volume.readFileSync("/clip.asf"), bytes);
});
