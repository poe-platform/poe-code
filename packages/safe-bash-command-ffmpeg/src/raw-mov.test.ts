import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createFfmpegCommand } from "./index.js";
import { executeWithFiles } from "./test-filesystem.test.js";

// FFmpeg 7.0.2: two RGB24 frames, byte i = (13*i+19)%256, encoded with
// -f rawvideo -pix_fmt rgb24 -s SIZE -r 2 -i pipe:0 -c:v rawvideo clip.mov.
// Mixed movies copy H.264 B-frames and an RGB24 track, with raw offsets 0/0.25s.
// Inputs, decode argv and expected pixels are recorded; no native process runs.
const recording = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/raw-mov.json.gz", import.meta.url))).toString()) as {
  fixtures: Record<string, string>;
  cases: { name: string; input: string; args: string[]; expected: string }[];
};

async function run(sample: typeof recording.cases[number], options: Parameters<typeof createFfmpegCommand>[0] = {},
  signal = new AbortController().signal) {
  const input = Buffer.from(recording.fixtures[sample.input]!, "hex");
  const files = new Map<string, Uint8Array>([["/in", input], ["/out", Buffer.from("keep")]]);
  let stderr = "";
  const result = await executeWithFiles(createFfmpegCommand(options), {
    command: "ffmpeg", args: sample.args, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, files);
  assert.deepEqual(Buffer.from(files.get("/in")!), input);
  return { ...result, stderr, output: Buffer.from(files.get("/out")!) };
}

for (const sample of recording.cases) {
  it(`matches recorded MOV pixels and raw/copy controls: ${sample.name}`, async () => {
    const result = await run(sample);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), sample.expected);
  });
}

const movie = recording.cases[0]!;

it("stops raw MOV decoding at the requested frame count", async () => {
  const result = await run({ ...movie, args: [...movie.args.slice(0, -1), "-frames:v", "1", "/out"] },
    { limits: { maxFrames: 1 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.output.toString("hex"), movie.expected.slice(0, 8 * 8 * 3 * 2));
});

for (const limits of [{ maxFrames: 1 }, { maxPixelsPerFrame: 63 }, { maxMemoryBytes: 1200 }, { maxOutputBytes: 383 }]) {
  it(`bounds raw MOV decoding without replacing output: ${JSON.stringify(limits)}`, async () => {
    const result = await run(movie, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output.toString(), "keep");
  });
}

it("cancels raw MOV decoding at a cooperative checkpoint without replacing output", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel raw MOV decoding");
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => {
    if (++checkpoints === 8) controller.abort(reason);
  });
  const files = new Map<string, Uint8Array>([
    ["/in", Buffer.from(recording.fixtures[movie.input]!, "hex")], ["/out", Buffer.from("keep")]
  ]);
  await assert.rejects(executeWithFiles(createFfmpegCommand(), {
    command: "ffmpeg", args: movie.args, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, files), error => error === reason);
  assert.equal(checkpoints, 8);
  assert.equal(Buffer.from(files.get("/out")!).toString(), "keep");
});
