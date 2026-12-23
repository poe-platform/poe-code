import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";

it("accepts explicit software decoding without changing raw frames or execution limits", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2-static records identical bytes for two 8x8 YUV420P frames.
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  const args = ["-y", "-hwaccel", "none", "-f", "rawvideo", "-video_size", "8x8",
    "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"];
  let stderr = "", checks = 0, reserved = 0;
  const context = {
    command: "ffmpeg", ...createCommandArguments(args), fs, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const limits = { maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000 };
  const result = await createFfmpegCommand({ limits }).execute(context);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  assert.deepEqual(await readFuseFile(fs, "/in"), input);
  assert.ok(checks > 0);
  assert.equal(reserved, 0);

  const sentinel = new TextEncoder().encode("keep");
  for (const limit of ["maxInputBytes", "maxMemoryBytes", "maxOutputBytes"] as const) {
    stderr = "";
    await writeFuseFile(fs, "/out", sentinel);
    const limited = await createFfmpegCommand({ limits: { ...limits, [limit]: 1 } }).execute(context);
    assert.notEqual(limited.exitCode, 0);
    assert.ok(stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
    assert.equal(reserved, 0);
  }
  for (const invalidArgs of [
    ...["cuda", "", "NONE"].map(value => ["-hwaccel", value, ...args.slice(3)]),
    ["-hwaccel"],
    [...args.slice(3, -1), "-hwaccel", "none", "/out"]
  ]) {
    stderr = "";
    const invalid = await createFfmpegCommand({ limits }).execute({ ...context, ...createCommandArguments(invalidArgs) });
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(stderr.includes("hwaccel"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
  }
  const reason = new Error("stop software decoding");
  for (const guard of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } }]) {
    await assert.rejects(async () => createFfmpegCommand({ limits }).execute({ ...context, ...guard }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/out"), sentinel);
    assert.equal(reserved, 0);
  }
});

for (const method of ["none", "auto"]) it(`accepts ${method} decoding in the synchronous PCM path`, () => {
  const input = Buffer.from("524946462c00000057415645666d74201000000001000200401f0000007d00000400100064617461080000000080ff7fffff0100", "hex");
  let output: Uint8Array | undefined;
  assert.equal(evalSyncFfmpeg(["-y", "-hwaccel", method, "-i", "/in.wav", "-f", "s16le", "/out"],
    undefined, () => input, (_path, bytes) => { output = bytes; return true; }), "");
  assert.deepEqual(output, new Uint8Array(input.subarray(44)));
  for (const args of [["-hwaccel"], ["-hwaccel", "cuda", "-i", "/in.wav", "/out"],
    ["-i", "/in.wav", "-hwaccel", "none", "/out"]]) {
    assert.equal(evalSyncFfmpeg(args, undefined, () => { throw new Error("unexpected read"); }), undefined);
  }
});
