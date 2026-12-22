import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-first-pass.json" with { type: "json" };

test("bundled ffmpeg writes first-pass statistics only to the selected prefix", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.input, "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "", reserved = 0, checks = 0;
  const context = {
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  for (const pass of [0, 1]) {
    const result = await createFfmpegCommand().execute({
      ...context,
      ...createCommandArguments(["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "yuv420p",
        "-video_size", "16x16", "-framerate", "5", "-i", "/in", "-c:v", "mpeg4",
        "-pass", String(pass), "-passlogfile", "/selected-pass", "-pix_fmt", "yuv420p",
        "-bitexact", "-f", "avi", "/out"])
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    assert.equal(createHash("sha256").update(await readFuseFile(fs, "/out")).digest("hex"), fixture.outputSHA256);
    if (pass === 0) await assert.rejects(readFuseFile(fs, "/selected-pass-0.log"), { code: "ENOENT" });
  }
  // FFmpeg 7.0.2 recording; FFmpeg 8 removed the unused skipcount field.
  const expectedStats = fixture.stats.split("skipcount:0 ").join("");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/selected-pass-0.log")), expectedStats);
  await assert.rejects(readFuseFile(fs, "/ffmpeg2pass-0.log"), { code: "ENOENT" });
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 0);
});
