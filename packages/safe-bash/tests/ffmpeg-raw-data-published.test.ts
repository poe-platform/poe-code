import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded native FFmpeg 7.0.2 result: raw data stream copy preserves every byte.
for (const [size, map, target] of [[4096, "0", "/out"], [2051, "0:d", "pipe:1"]] as const) {
  test(`bundled ffmpeg copies ${size} raw data bytes using ${map}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Uint8Array.from({ length: size }, (_, index) => index % 256);
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const stdout: Uint8Array[] = [];
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "data", "-i", "/in", "-map", map, "-c:d", "copy", "-f", "data", target],
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = target === "pipe:1" ? Buffer.concat(stdout) : await readFuseFile(fs, target);
    assert.deepEqual(new Uint8Array(output), input);
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.ok(checks > 0);
    assert.ok(peak > size);
    assert.equal(reserved, 0);
  });
}
