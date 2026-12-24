import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import { createFfprobeCommand } from "../src/commands/ffprobe/index.js";

// Recorded FFmpeg 7.0.2 response for the virtual lavfi input; no host devices.
const listing = "Auto-detected sources for lavfi:\nCannot list sources: Function not implemented\n";

for (const command of ["ffmpeg", "ffprobe"] as const) {
  const create = command === "ffmpeg" ? createFfmpegCommand : createFfprobeCommand;
  test(`bundled ${command} lists lavfi sources without changing virtual media`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", checks = 0, reserved = 0;
    const result = await create({ limits: { maxOutputBytes: listing.length } }).execute({
      command, args: ["-hide_banner", "-sources", "lavfi"], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stdout, listing);
    assert.equal(stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/in"), input);
    await assert.rejects(readFuseFile(fs, "/out"), { code: "ENOENT" });
    assert.ok(checks > 0);
    assert.equal(reserved, 0);
  });

  test(`bundled ${command} keeps source listing bounded and cancellable`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdoutBytes = 0, stderr = "", reserved = 0;
    const context = {
      command, args: ["-hide_banner", "-sources", "lavfi"], fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdoutBytes += bytes.length; } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
    };
    const result = await create({ limits: { maxOutputBytes: listing.length - 1 } }).execute(context);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("Media output limit exceeded"), stderr);
    assert.ok(stdoutBytes < listing.length);
    assert.equal(reserved, 0);
    const reason = new Error("cancel source listing");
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
