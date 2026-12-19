import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createFfmpegCommand } from "../src/commands/ffmpeg/portable.js";

test("bundled ffmpeg admits nested Taylor coefficients against the caller CPU limit", async (t) => {
  let now = 0;
  let reads = 0;
  t.mock.method(Date, "now", () => now);
  t.mock.method(Math, "sin", () => {
    now = 2;
    assert.ok(++reads <= 4096, "coefficient work must reach CPU admission");
    return 0;
  });
  const fs = createMemoryFuseFileSystem();
  const command = createFfmpegCommand({ limits: { maxCpuMs: 1 } });
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in.raw", new Uint8Array(8));
    await writeFuseFile(fs, "/out.raw", Buffer.from("KEEP"));
    const result = await command.execute({
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in.raw",
        "-af", String.raw`aeval=taylor(taylor(sin(val(0))\,0)\,0)`, "-f", "s16le", "/out.raw"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("maxCpuMs"), stderr);
    assert.ok(reads > 0 && reads <= 1024);
    assert.equal(Buffer.from(await readFuseFile(fs, "/out.raw")).toString(), "KEEP");
  } finally {
    await fs.destroy();
  }
});
