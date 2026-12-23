import assert from "node:assert/strict";
import { it } from "node:test";
import type { CommandContext } from "safe-bash-contracts/command";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// 100 ms of mono PCM16 at 8 kHz; loudnorm negotiates Float64 at 192 kHz.
const input = Buffer.from("8801b203b203880178fe4efc4efc78fe".repeat(100), "hex");

function run(filter: string, memoryBudget?: CommandContext["memoryBudget"],
  limits = {}, signal = new AbortController().signal) {
  const files = new Map<string, Uint8Array>([["/in", input], ["/out", Buffer.from("keep")]]);
  let stderr = "";
  const execution = executeWithFiles(createFfmpegCommand({ limits }), {
    command: "ffmpeg", args: ["-y", "-v", "error", "-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in",
      "-af", filter, "-ar", "8000", "-c:a", "pcm_u8", "-f", "u8", "/out"],
    cwd: "/", env: {}, signal, ...(memoryBudget ? { memoryBudget } : {}),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  return { files, execution, stderr: () => stderr };
}

for (const cap of [32768, 1048576]) {
  it(`admits ordinary PCM but refuses loudnorm before ${cap === 32768 ? "resampling" : "meter"} allocation`, async t => {
    const denied = new Error("caller memory exhausted");
    let live = 0, reservations = 0, releases = 0, rejected = 0;
    const memoryBudget = { reserve(bytes: number) {
      if (live + bytes > cap) { rejected++; throw denied; }
      live += bytes;
      reservations++;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; releases++; };
    } };
    const ordinary = run("anull", memoryBudget);
    assert.equal((await ordinary.execution).exitCode, 0, ordinary.stderr());
    assert.equal(ordinary.files.get("/out")!.length, 800);
    assert.equal(live, 0);
    let resamples = 0, rings = 0;
    t.mock.method(globalThis, "Float64Array", new Proxy(Float64Array, {
      construct(target, args) {
        if (args[0] === 19200) resamples++;
        if (args[0] === 576000) rings++;
        return Reflect.construct(target, args);
      }
    }));
    const normalized = run("loudnorm=LRA=1", memoryBudget);
    await assert.rejects(normalized.execution, error => error === denied);
    assert.equal(rejected, 1);
    assert.equal(rings, 0);
    assert.equal(resamples, cap === 32768 ? 0 : 1);
    assert.equal(new TextDecoder().decode(normalized.files.get("/out")), "keep");
    assert.equal(live, 0);
    assert.equal(releases, reservations);
  });
}

it("preserves loudnorm PCM with shared admission and releases every reservation", async () => {
  const baseline = run("loudnorm=LRA=1");
  assert.equal((await baseline.execution).exitCode, 0, baseline.stderr());
  let live = 0, peak = 0, reservations = 0, releases = 0;
  const admitted = run("loudnorm=LRA=1", { reserve(bytes) {
    live += bytes;
    peak = Math.max(peak, live);
    reservations++;
    let released = false;
    return () => { assert.equal(released, false); released = true; live -= bytes; releases++; };
  } });
  assert.equal((await admitted.execution).exitCode, 0, admitted.stderr());
  assert.equal(admitted.files.get("/out")!.length, 800);
  assert.deepEqual(admitted.files.get("/out"), baseline.files.get("/out"));
  assert.ok(peak >= 2 * 576000 * 8 + 19200 * 8, "both meters and resampled PCM are admitted");
  assert.equal(live, 0);
  assert.equal(releases, reservations);
});

for (const outcome of ["local limit", "cancel", "later filter failure"] as const) {
  it(`releases loudnorm reservations on ${outcome} without replacing output`, async () => {
    const controller = new AbortController();
    const cancelled = new Error("cancel loudnorm");
    let live = 0, peak = 0, reservations = 0, releases = 0;
    const result = run(outcome === "later filter failure" ? "loudnorm=LRA=1,unknown" : "loudnorm=LRA=1", {
      reserve(bytes) {
        live += bytes;
        peak = Math.max(peak, live);
        reservations++;
        if (outcome === "cancel" && live > 1048576) controller.abort(cancelled);
        let released = false;
        return () => { assert.equal(released, false); released = true; live -= bytes; releases++; };
      }
    }, outcome === "local limit" ? { maxMemoryBytes: 1048576 } : {}, controller.signal);
    if (outcome === "cancel") await assert.rejects(result.execution, error => error === cancelled);
    else {
      assert.notEqual((await result.execution).exitCode, 0);
      assert.match(result.stderr(), outcome === "local limit" ? /maxMemoryBytes/ : /unknown/);
    }
    assert.ok(peak >= 19200 * 8, "failure follows resampling admission");
    assert.equal(new TextDecoder().decode(result.files.get("/out")), "keep");
    assert.equal(live, 0);
    assert.equal(releases, reservations);
  });
}
