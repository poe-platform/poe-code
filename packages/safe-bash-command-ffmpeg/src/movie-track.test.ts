import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { parseMovie } from "./movie.js";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./movie-track-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; secondHex?: string; limits: Record<string, number> };
  proof: { expectedHex: string; expectedPTSSeconds: number[] };
}[];

for (const { case: sample, proof } of fixtures) {
  it(`movie matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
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

for (const limits of [{ maxFrames: 1 }, { maxMemoryBytes: 128 }, { maxInputBytes: 128 }, { maxOutputBytes: 1 }]) {
  it(`movie enforces ${JSON.stringify(limits)} before replacing output`, async () => {
    const sample = fixtures[0]!.case;
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")], ["/out", Buffer.from("keep")]]);
    let stderr = "";
    const result = await executeWithFiles(createFfmpegCommand({ limits: { ...sample.limits, ...limits } }), {
      command: "ffmpeg", args: ["-y", ...sample.args], cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("maxInputBytes" in limits ? "EFBIG" : Object.keys(limits)[0]!), stderr);
    assert.equal(Buffer.from(files.get("/out")!).toString(), "keep");
  });
}

it("movie rejects protocols and invalid stream and thread options", () => {
  for (const argument of ["filename=https\\://example.test/in", "filename=-", "filename=/in:si=-2",
    "filename=/in:dec_threads=-1", "filename=/in:s=a\\:0", "filename=/in:s=v\\:1+v\\:0", "filename=/in:unknown=1"]) {
    assert.throws(() => parseMovie(argument));
  }
});

it("movie cancels cooperatively without replacing output", async () => {
  const sample = fixtures[8]!.case;
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")], ["/out", Buffer.from("keep")]]);
  const controller = new AbortController();
  const reason = new Error("cancel movie decoding");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 8) controller.abort(reason); });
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
  assert.equal(checkpoints, 8);
  assert.equal(Buffer.from(files.get("/out")!).toString(), "keep");
});
