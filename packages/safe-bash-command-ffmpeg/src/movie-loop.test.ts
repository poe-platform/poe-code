import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { parseMovie } from "./movie.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./movie-loop-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; secondHex?: string; limits: Record<string, number> };
  proof: { expectedHex: string; expectedPTSSeconds: number[] };
}[];

for (const { case: sample, proof } of fixtures) {
  it(`movie loop matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")]]);
    if (sample.secondHex) files.set("/in2", Buffer.from(sample.secondHex, "hex"));
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: sample.limits }), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString("hex"), proof.expectedHex);
    const timestamps = stderr.split("\n").filter(line => line.includes("pts_time:"))
      .map(line => Number(line.split("pts_time:")[1]!.trim().split(" ")[0]));
    assert.deepEqual(timestamps, proof.expectedPTSSeconds);
  });
}

for (const limits of [{ maxFrames: 7 }, { maxSamplesPerTrack: 7 }, { maxMemoryBytes: 128 }, { maxOutputBytes: 1 }]) {
  it(`movie replay enforces ${JSON.stringify(limits)} without replacing output`, async () => {
    const sample = fixtures[0]!.case;
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")], ["/out", Buffer.from("keep")]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: { ...sample.limits, ...limits } }), {
      command: "ffmpeg", args: ["-y", ...sample.args], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString(), "keep");
  });
}

it("movie rejects unbounded and invalid replay counts", () => {
  for (const value of ["0", "-1", "1.5", "2147483648", "Infinity", "NaN", ""]) {
    assert.throws(() => parseMovie(`filename=/in:loop=${value}`), /finite positive integer/);
  }
});

it("movie replay checks cancellation cooperatively", async () => {
  const sample = fixtures[0]!.case;
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")], ["/out", Buffer.from("keep")]]);
  const controller = new AbortController();
  const reason = new Error("cancel movie replay");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (++checkpoints === 14) controller.abort(reason);
  });
  let stderr = "";
  try {
    const result = await executeWithFiles(createFfmpegCommand({ limits: sample.limits }), {
      command: "ffmpeg", args: ["-y", ...sample.args], cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(reason.message), stderr);
  } catch (error) { assert.equal(error, reason); }
  assert.equal(checkpoints, 14);
  assert.equal(Buffer.from(files.get("/out")!).toString(), "keep");
});
