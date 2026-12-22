import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";

it("accepts recast_media without a decoder override and preserves rawvideo and execution guards", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2-static recording: two identical 8x8 YUV420P frames pass through unchanged.
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  const sentinel = new TextEncoder().encode("keep");
  let stderr = "";
  const context = {
    command: "ffmpeg", ...createCommandArguments(["-y", "-recast_media", "-f", "rawvideo",
      "-video_size", "8x8", "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in",
      "-f", "rawvideo", "/out"]),
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  };
  const limits = { maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000 };
  const result = await createFfmpegCommand({ limits }).execute(context);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);

  for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
    stderr = "";
    await writeFuseFile(fs, "/out", sentinel);
    const limited = await createFfmpegCommand({ limits: { ...limits, [limit]: 1 } }).execute(context);
    assert.notEqual(limited.exitCode, 0);
    assert.ok(stderr.includes(limit), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
  }

  const reason = new Error("stop recast conversion");
  for (const guard of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    await assert.rejects(async () => createFfmpegCommand({ limits }).execute({ ...context, ...guard }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
  }
});
