import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { parseMovie } from "./movie.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./movie-seek-fixtures.json", import.meta.url), "utf8")) as {
  case: { name: string; args: string[]; inputHex: string; secondHex?: string; limits: Record<string, number> };
  proof: { expectedHex: string; expectedPTSSeconds: number[] };
}[];

for (const { case: sample, proof } of fixtures) {
  it(`movie seek matches recorded FFmpeg 7.0.2: ${sample.name}`, async () => {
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

for (const limits of [{ maxFrames: 1 }, { maxMemoryBytes: 64 }, { maxInputBytes: 10 }, { maxOutputBytes: 10 }]) {
  it(`movie seek enforces ${Object.keys(limits)[0]}`, async () => {
    const sample = fixtures[1]!.case;
    const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")]]);
    let failed = false;
    try {
      const result = await executeWithFiles(createFfmpegCommand({ limits: { ...sample.limits, ...limits } }), {
        command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
      }, files);
      failed = result.exitCode !== 0;
    } catch { failed = true; }
    assert.equal(failed, true);
    assert.equal(files.has("/out"), false);
  });
}

it("movie seek honors cancellation", async () => {
  const sample = fixtures[1]!.case;
  const files = new Map<string, Uint8Array>([["/in", Buffer.from(sample.inputHex, "hex")]]);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, files));
  assert.equal(files.has("/out"), false);
});

it("movie accepts both seek aliases and positional seconds, rejecting invalid positions", () => {
  for (const argument of ["/in:yuv4mpegpipe:-1:0.5", "filename=/in:seek_point=0.5", "filename=/in:sp=0.5"]) {
    assert.equal(parseMovie(argument).seekPoint, 0.5);
  }
  assert.equal(parseMovie("filename=/in:sp=0").seekPoint, 0);
  for (const value of ["", "-1", "NaN", "Infinity", "1e20"]) {
    assert.throws(() => parseMovie(`filename=/in:sp=${value}`), /invalid seek_point/);
  }
});
