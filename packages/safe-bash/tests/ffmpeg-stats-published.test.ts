import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const input = Buffer.alloc(1600);
for (let i = 0; i < 800; i++) input.writeInt16LE(i - 400, i * 2);

// FFmpeg n7.0.2 fftools/ffmpeg.c print_report: explicit -stats bypasses
// the info log threshold, ends with a newline, and is independent of -progress.
for (const source of ["/input.raw", "pipe:0"]) {
  for (const stats of ["-stats", "-nostats"]) {
    test(`bundled ffmpeg honors ${stats} under -v error with ${source}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      try {
        if (source !== "pipe:0") await writeFuseFile(fs, source, input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: ["-v", "error", stats, ...(source === "pipe:0" ? ["-progress", "pipe:1"] : []),
            "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", source, "-f", "s16le", "/out.raw"],
          fs, cwd: "/", env: {}, stdin: toByteSource(source === "pipe:0" ? input : ""),
          stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
          stderr: { async write(bytes) { stderr.push(bytes.slice()); } }, signal: AbortSignal.timeout(10000)
        });
        const diagnostic = Buffer.concat(stderr).toString();
        assert.equal(result.exitCode, 0, diagnostic);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), input);
        const progress = Buffer.concat(stdout).toString();
        if (source === "pipe:0") {
          assert.ok(progress.endsWith("progress=end\n"), progress);
          assert.ok(progress.includes("total_size=1600\n"), progress);
          assert.ok(progress.includes("out_time_us=100000\n"), progress);
        } else assert.equal(progress, "");
        if (stats === "-nostats") assert.equal(diagnostic, "");
        else {
          assert.ok(diagnostic.endsWith("\n"), diagnostic);
          const final = diagnostic.trimEnd().split("\r").at(-1)!;
          assert.ok(final.includes("size="), final);
          assert.ok(final.includes("2KiB"), final);
          assert.ok(final.includes("time=00:00:00.10"), final);
          assert.ok(final.includes("bitrate= 128.0kbits/s"), final);
          assert.ok(final.includes("speed="), final);
          assert.ok(!diagnostic.includes("progress="), diagnostic);
        }
      } finally { await fs.destroy(); }
    });
  }
}

for (const [limits, message] of [
  [{ maxOutputBytes: 100 }, "output limit exceeded"],
  [{ maxOperations: 1 }, "operation limit exceeded"]
] as const) {
  test(`bundled ffmpeg with -stats retains ${message}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const stderr: Uint8Array[] = [];
    let outputBytes = 0;
    try {
      const result = await createFfmpegCommand({ limits }).execute({
        command: "ffmpeg", args: ["-v", "error", "-stats", "-f", "s16le", "-ar", "8000", "-ac", "1",
          "-i", "pipe:0", "-f", "s16le", "pipe:1"],
        fs, cwd: "/", env: {}, stdin: toByteSource(input), signal: AbortSignal.timeout(10000),
        stdout: { async write(bytes) { outputBytes += bytes.length; } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 1);
      assert.ok(Buffer.concat(stderr).toString().includes(message), Buffer.concat(stderr).toString());
      assert.equal(outputBytes, 0);
    } finally { await fs.destroy(); }
  });
}

test("bundled ffmpeg with -stats preserves cancellation during stream input", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("stop ffmpeg");
  let reading = false;
  let reservation = 0;
  try {
    const execution = createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-stats", "-f", "s16le", "-ar", "8000", "-ac", "1",
        "-i", "pipe:0", "-f", "s16le", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {
        reading = true;
        controller.abort(reason);
        yield input;
      })(),
      memoryBudget: { reserve(bytes) { reservation += bytes; return () => { reservation -= bytes; }; } },
      stdout: { async write() {} }, stderr: { async write() {} }
    });
    await assert.rejects(Promise.resolve(execution), error => error === reason);
    assert.equal(reading, true);
    assert.equal(reservation, 0);
  } finally { await fs.destroy(); }
});
