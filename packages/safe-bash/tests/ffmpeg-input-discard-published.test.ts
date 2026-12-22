import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/ffmpeg-input-discard.mkv", import.meta.url));

test("bundled ffmpeg honors input subtitle discard with explicit stream copy", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.mkv", input);
  let stdout = "", stderr = "", checks = 0, reserved = 0, peak = 0;
  const context = { command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) {
      reserved += bytes;
      peak = Math.max(peak, reserved);
      return () => { reserved -= bytes; };
    } }
  };
  for (const discard of [false, true]) {
    stdout = "";
    stderr = "";
    const result = await createFfmpegCommand().execute({ ...context,
      args: ["-v", "error", "-y", ...(discard ? ["-discard:s", "all"] : []),
        "-i", "/in.mkv", "-map", "0", "-c", "copy", "/out.mkv"] });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(reserved, 0);
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-v", "error", "-show_entries", "stream=codec_type,codec_name", "-of", "json", "/out.mkv"] });
    assert.equal(probe.exitCode, 0, stderr);
    const audio = { codec_name: "pcm_s16le", codec_type: "audio" };
    const subtitle = { codec_name: "subrip", codec_type: "subtitle" };
    assert.deepEqual(JSON.parse(stdout).streams, discard ? [audio] : [subtitle, audio, subtitle]);
    assert.equal(reserved, 0);
  }
  assert.ok(checks > 1);
  assert.ok(peak > input.length);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mkv")), input);
});
