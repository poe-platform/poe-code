import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

const fixtures = JSON.parse(readFileSync(new URL("./movie-opts-fixtures.json", import.meta.url), "utf8")) as {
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

for (const [name, limits] of Object.entries({
  frames: { maxFrames: 2 },
  emittedFrames: { maxFrames: 4 },
  input: { maxInputBytes: 32 },
  memory: { maxMemoryBytes: 32 },
  output: { maxOutputBytes: 32 }
})) {
  it(`movie raw frames honor the ${name} limit`, async () => {
    const sample = fixtures[0]!.case;
    const files = new Map([["/in", Buffer.from(sample.inputHex, "hex")]]);
    const result = await executeWithFiles(createFfmpegCommand({ limits: { ...sample.limits, ...limits } }), {
      command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
    }, files);
    assert.notEqual(result.exitCode, 0);
    assert.equal(files.has("/out"), false);
  });
}

it("movie raw frames honor cancellation", async () => {
  const sample = fixtures[0]!.case;
  const controller = new AbortController();
  controller.abort();
  const files = new Map([["/in", Buffer.from(sample.inputHex, "hex")]]);
  await assert.rejects(executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, files), { name: "AbortError" });
  assert.equal(files.has("/out"), false);
});

it("movie stops when cancelled while emitting frames", async () => {
  const sample = fixtures[0]!.case;
  const controller = new AbortController();
  const files = new Map([["/in", Buffer.from(sample.inputHex, "hex")]]);
  await assert.rejects(executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) {
      if (new TextDecoder().decode(bytes).includes("pts_time:")) controller.abort();
    } }
  }, files), { name: "AbortError" });
  assert.equal(files.has("/out"), false);
});
