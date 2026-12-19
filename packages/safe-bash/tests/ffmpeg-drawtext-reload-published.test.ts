import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

async function render(fs: ReturnType<typeof createMemoryFuseFileSystem>, reload: string, destination = "pipe:1") {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg",
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "32x16",
      "-framerate", "1", "-i", "/in", "-vf", `drawtext=textfile=/text.txt:fontsize=8:fontcolor=white:x=2:y=2${reload}`,
      "-frames:v", "1", "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-f", "rawvideo", destination],
    fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
  });
  return { ...result, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr).toString() };
}

test("bundled drawtext accepts reload intervals from zero through INT_MAX", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", new Uint8Array(32 * 16 * 3));
    await writeFuseFile(fs, "/text.txt", new TextEncoder().encode("H"));
    const baseline = await render(fs, "");
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    assert.equal(baseline.stdout.length, 32 * 16 * 3);
    assert.ok(baseline.stdout.some(value => value > 0), "textfile must render visible text");
    for (const interval of ["0", "1", "2147483647"]) {
      const result = await render(fs, `:reload=${interval}`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(result.stdout, baseline.stdout);
    }
  } finally { await fs.destroy(); }
});

test("bundled drawtext rejects out-of-range reload intervals without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", new Uint8Array(32 * 16 * 3));
    await writeFuseFile(fs, "/text.txt", new TextEncoder().encode("H"));
    const previous = new TextEncoder().encode("keep existing output");
    await writeFuseFile(fs, "/out", previous);
    for (const interval of ["-1", "2147483648"]) {
      const result = await render(fs, `:reload=${interval}`, "/out");
      assert.notEqual(result.exitCode, 0, `reload=${interval}`);
      assert.ok(result.stderr.includes("reload"), result.stderr);
      assert.ok(result.stderr.includes("out of range"), result.stderr);
      assert.equal(result.stdout.length, 0);
      assert.deepEqual(await readFuseFile(fs, "/out"), previous);
    }
  } finally { await fs.destroy(); }
});
