import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-dedot.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 gray rawvideo, including moving rectangles and texture.
for (const fixture of cases) {
  test(`bundled dedot matches every native byte and drains ${fixture.name}`, async () => {
    const input = gunzipSync(Buffer.from(fixture.input, "base64"));
    const expected = gunzipSync(Buffer.from(fixture.expected, "base64"));
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, expected);
      assert.equal(output.length, fixture.width * fixture.height * fixture.frames);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("bundled dedot preserves 4 fps timestamps through EOF and the null control", async () => {
  const fixture = cases[3]!;
  const input = gunzipSync(Buffer.from(fixture.input, "base64"));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const context = {
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    };
    const args = [...fixture.args];
    args[args.lastIndexOf("rawvideo")] = "framehash";
    const result = await createFfmpegCommand().execute({ ...context, args });
    assert.equal(result.exitCode, 0, stderr);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
    assert.ok(output.includes("#tb 0: 1/4\n"), output);
    assert.deepEqual(output.split("\n").filter(line => line && !line.startsWith("#"))
      .map(line => line.split(",").slice(0, 5).map(field => Number(field.trim()))),
    Array.from({ length: fixture.frames }, (_, i) => [0, i, i, 1, fixture.width * fixture.height]));
    const control = await createFfmpegCommand().execute({ ...context,
      args: fixture.args.map(arg => arg === "dedot" ? "null" : arg === "/out" ? "/control" : arg) });
    assert.equal(control.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/control")), input);
  } finally { await fs.destroy(); }
});

for (const limits of [{ maxInputBytes: 1 }, { maxFileBytes: 1 }, { maxOperations: 1 }]) {
  test(`bundled dedot retains ${Object.keys(limits)[0]}`, async () => {
    const fixture = cases[3]!;
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(fixture.input, "base64")));
      let stderr = "";
      const result = await createFfmpegCommand({ limits }).execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 1, stderr);
      assert.ok(stderr.includes("limit exceeded"), stderr);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const stop of ["memory", "work", "cancel"] as const) {
  test(`bundled dedot honors ${stop} admission and releases its reservation`, async () => {
    const fixture = cases[3]!;
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`stop dedot ${stop}`);
    let reserved = 0, checks = 0, reservations = 0;
    try {
      await writeFuseFile(fs, "/in", gunzipSync(Buffer.from(fixture.input, "base64")));
      await assert.rejects(async () => createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) {
          if (stop === "cancel" && new TextDecoder().decode(bytes).includes("Input #0")) controller.abort(reason);
        } },
        checkBudget() { if (++checks === 3 && stop === "work") throw reason; },
        memoryBudget: { reserve(bytes) {
          reservations++;
          assert.ok(bytes >= 512 * 1024 * 1024);
          if (stop === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      }), error => error === reason);
      assert.equal(reservations, 1);
      if (stop === "work") assert.equal(checks, 3);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
