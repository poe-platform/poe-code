import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg recognizes the recorded mono IAMF group on a null output", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2: mono 8000 Hz PCM; null output writes no encoded payload.
  const input = Buffer.concat([
    Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
    Buffer.from(Array.from({ length: 8448 }, (_, i) => i % 256))
  ]);
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  let checks = 0, reserved = 0, peak = 0;
  for (const [level, grouped] of [["error", false], ["error", true], ["info", true]] as const) {
    let stdout = "", stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", level, "-y", "-i", "/in", "-map", "0:a", "-c:a", "libopus",
        ...(grouped ? ["-stream_group", "type=iamf_audio_element:id=1:st=0,layer=ch_layout=mono"] : []),
        "-f", "null", "/out"],
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    if (level === "error") assert.equal(stderr, "");
    else {
      assert.ok(stderr.includes("Stream group #0:0: IAMF Audio Element"), stderr);
      assert.ok(stderr.includes("Layer 0: mono"), stderr);
    }
    assert.equal(reserved, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
  }
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
  assert.ok(checks > 0);
  assert.ok(peak > input.length);
});
