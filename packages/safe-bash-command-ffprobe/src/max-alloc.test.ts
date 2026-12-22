import assert from "node:assert/strict";
import { it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Recorded FFmpeg 7.0.2-static fixtures: two 8x8 frames and a 0.528-second WAV.
const input = Buffer.concat([
  Buffer.from("524946462421000057415645666d74201000000001000100401f0000803e0000020010006461746100210000", "hex"),
  Uint8Array.from({ length: 8448 }, (_, i) => i % 256)
]);
const args = ["-v", "error", "-show_entries", "format=duration", "-of", "json", "/in"];

async function run(extra = ["-max_alloc", "16777216"],
  limits: NonNullable<Parameters<typeof createFfprobeCommand>[0]>["limits"] = {},
  context: Partial<CommandContext> = {}) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", new TextEncoder().encode("keep"));
    let stdout = "", stderr = "";
    const result = await createFfprobeCommand({ limits: { maxMemoryBytes: 8388608, maxOutputBytes: 131072, maxCpuMs: 2000, ...limits } }).execute({
      command: "ffprobe", ...createCommandArguments([...extra, ...args]),
      cwd: "/", env: {}, fs, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      ...context
    });
    return { ...result, stdout, stderr, output: await readFuseFile(fs, "/out") };
  } finally { await fs.destroy(); }
}

it("accepts -max_alloc above the configured memory budget and preserves recorded output", async () => {
  const result = await run();
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { format: { duration: "0.528000" } });
});

for (const value of ["", "bad", "-1", "1.5", "Infinity", "9007199254740992"]) {
  it(`rejects invalid -max_alloc ${JSON.stringify(value)} without changing output`, async () => {
    const result = await run(["-max_alloc", value]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("-max_alloc requires"), result.stderr);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  });
}

it("enforces a small per-allocation ceiling", async () => {
  const result = await run(["-max_alloc", "1"]);
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("-max_alloc exceeded"), result.stderr);
  assert.equal(new TextDecoder().decode(result.output), "keep");
});

for (const limit of ["maxMemoryBytes", "maxInputBytes", "maxOutputBytes"] as const) {
  it(`does not relax ${limit}`, async () => {
    const result = await run(undefined, { [limit]: 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit), result.stderr);
    assert.equal(new TextDecoder().decode(result.output), "keep");
  });
}

it("retains cancellation", async () => {
  const reason = new Error("cancel max_alloc");
  await assert.rejects(run(undefined, undefined, { signal: AbortSignal.abort(reason) }), error => error === reason);
});

it("retains the parent CPU budget", async () => {
  const reason = new Error("parent CPU budget exceeded");
  await assert.rejects(run(undefined, undefined, { checkBudget() { throw reason; } }), error => error === reason);
});

it("rejects a missing allocation value", async () => {
  const result = await run([], undefined, createCommandArguments(["-max_alloc"]));
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("Missing value for -max_alloc"), result.stderr);
});

it("uses the last allocation value", async () => {
  const result = await run(["-max_alloc", "0", "-max_alloc", "16777216"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { format: { duration: "0.528000" } });
});

it("routes allocation requests through the budgeted command", () => {
  assert.equal(evalSyncFfprobe(undefined, ["-max_alloc", "16777216", ...args], () => {
    assert.fail("synchronous fast path must not bypass allocation accounting");
  }), undefined);
});
