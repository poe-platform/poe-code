import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./fixtures/convolution-planes.json" with { type: "json" };

async function run(size: string, args: string[]) {
  const input = Buffer.from(reference.inputs[size as keyof typeof reference.inputs], "hex");
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", args, cwd: "/", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") as Buffer : undefined };
}

// Recorded FFmpeg 7.0.2 output: three frames, each YUVA plane alone and all together.
for (const { size, args, hex } of reference.cases) {
  it(`matches native ${args[args.indexOf("-vf") + 1]} at ${size}`, async () => {
    const result = await run(size, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output?.toString("hex"), hex);
  });
}

for (const size of Object.keys(reference.inputs)) {
  it(`preserves all planes with the default identity convolution at ${size}`, async () => {
    const args = [...reference.cases.find(value => value.size === size)!.args];
    args[args.indexOf("-vf") + 1] = "convolution";
    const result = await run(size, args);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output?.toString("hex"), reference.inputs[size as keyof typeof reference.inputs]);
  });
}
