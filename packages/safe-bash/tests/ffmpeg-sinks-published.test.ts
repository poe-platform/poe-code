import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

for (const command of ["ffmpeg", "ffprobe"] as const) {
  const create = command === "ffmpeg" ? createFfmpegCommand : createFfprobeCommand;
  test(`bundled ${command} lists no sinks for input-only lavfi`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", checks = 0, reserved = 0;
    const context = {
      command, args: ["-hide_banner", "-sinks", "lavfi"], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000),
      stdin: (async function* () { yield new Uint8Array(); throw new Error("sinks consumed stdin"); })(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
    };
    const result = await create({ limits: { maxOutputBytes: 1 } }).execute(context);
    // Recorded FFmpeg 7.0.2 response: success, no output and no new files.
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, "");
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    assert.deepEqual(await readFuseDirectory(fs, "/"), [
      { name: new TextEncoder().encode("in"), type: "file", nextOffset: 1n }
    ]);
    assert.ok(checks > 0);
    assert.equal(reserved, 0);

    const reason = new Error("cancel sink listing");
    await assert.rejects(async () => create().execute({ ...context, signal: AbortSignal.abort(reason) }), error => error === reason);
    const cpuLimit = new Error("CPU limit");
    await assert.rejects(async () => create().execute({ ...context, checkBudget() { throw cpuLimit; } }), error => error === cpuLimit);
    const memoryLimit = new Error("memory limit");
    await assert.rejects(async () => create().execute({ ...context,
      memoryBudget: { reserve() { throw memoryLimit; } }
    }), error => error === memoryLimit);
    assert.equal(reserved, 0);
  });
}
