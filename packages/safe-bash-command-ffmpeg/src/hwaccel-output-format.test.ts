import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";

// FFmpeg 7.0.2, software Lavapipe, three recorded repetitions: all 2048 bytes
// are unchanged, including with gray selected. This reproduces fixtures.chart.hex.
const input = Uint8Array.from({ length: 2048 }, (_, i) =>
  Math.floor(i / 1024) * 13 + Math.floor(i / 64) % 16 * 9 + Math.floor(i / 4) % 16 * 17 + i % 4 * 57);
const inputArgs = ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16", "-framerate", "4", "-i", "/in.raw"];
const outputArgs = ["-vf", "null", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out.raw"];
const warning = "Unrecognised hwaccel output format: missing";

test("hwaccel output format diagnoses only matching streams and leaves software frames unchanged", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in.raw", input);
  let stderr = "", checks = 0, reserved = 0;
  const context = {
    command: "ffmpeg", fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write(bytes: Uint8Array) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
    checkBudget() { checks++; },
    memoryBudget: { reserve(bytes: number) { reserved += bytes; return () => { reserved -= bytes; }; } }
  };
  const limits = { maxMemoryBytes: 8388608, maxCpuMs: 2000 };
  for (const [options, warns] of [
    [[], false],
    [["-hwaccel_output_format", "missing"], true],
    [["-hwaccel_output_format:v:0", "missing"], true],
    [["-hwaccel_output_format:v:1", "missing"], false],
    [["-hwaccel_output_format", "gray"], false],
    [["-hwaccel_output_format", "rgba"], false],
    [["-hwaccel_output_format", "vulkan"], false],
    [["-hwaccel_output_format", "gray8"], false],
    [["-hwaccel_output_format", "rgb48"], false],
    [["-hwaccel_output_format:a:0", "missing"], false],
    [["-hwaccel_output_format:0", "missing"], true],
    [["-hwaccel_output_format", "missing", "-hwaccel_output_format:v:0", "rgba"], false],
    [["-hwaccel_output_format", "rgba", "-hwaccel_output_format:v:0", "missing"], true],
    [["-hwaccel_output_format", "missing", "-v", "error"], false]
  ] as const) {
    stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({ ...context,
      ...createCommandArguments(["-y", "-v", "warning", ...options, ...inputArgs, ...outputArgs]) });
    assert.equal(result.exitCode, 0, `${options.join(" ")}: ${stderr}`);
    assert.equal(stderr.trim(), warns ? warning : "");
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), input);
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
    assert.equal(reserved, 0);
  }
  assert.ok(checks > 0);

  // Input options reset at -i; processing another output must not repeat warnings.
  stderr = "";
  const multiple = await createFfmpegCommand({ limits }).execute({ ...context,
    ...createCommandArguments(["-y", "-v", "warning", "-hwaccel_output_format", "missing",
      ...inputArgs, ...inputArgs, "-map", "0:v", ...outputArgs,
      "-map", "1:v", ...outputArgs.slice(0, -1), "/second.raw"]) });
  assert.equal(multiple.exitCode, 0, stderr);
  assert.equal(stderr.trim(), warning);
  assert.deepEqual(await readFuseFile(fs, "/out.raw"), input);
  assert.deepEqual(await readFuseFile(fs, "/second.raw"), input);

  const args = createCommandArguments(["-y", "-v", "warning", "-hwaccel_output_format:v:0", "missing", ...inputArgs, ...outputArgs]);
  const sentinel = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/out.raw", sentinel);
  for (const invalid of [
    ["-hwaccel_output_format"],
    [...inputArgs, "-hwaccel_output_format", "rgba", ...outputArgs],
    ["-hwaccel_output_format:v:bad", "missing", ...inputArgs, ...outputArgs]
  ]) {
    stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({ ...context,
      ...createCommandArguments(["-y", ...invalid]) });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("hwaccel_output_format") || stderr.includes("Invalid stream specifier"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
    assert.equal(reserved, 0);
  }
  for (const limit of ["maxMemoryBytes", "maxOutputBytes"] as const) {
    stderr = "";
    const result = await createFfmpegCommand({ limits: { ...limits, [limit]: 1 } }).execute({ ...context, ...args });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(limit), stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
    assert.equal(reserved, 0);
  }
  const reason = new Error("stop decoding");
  for (const guard of [{ signal: AbortSignal.abort(reason) }, { checkBudget() { throw reason; } },
    { memoryBudget: { reserve() { throw reason; } } }]) {
    await assert.rejects(async () => createFfmpegCommand({ limits }).execute({ ...context, ...args, ...guard }), error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
    assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
    assert.equal(reserved, 0);
  }
});
