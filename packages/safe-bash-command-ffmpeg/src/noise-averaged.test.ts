import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegLimits } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const reference = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/noise-averaged.json.gz", import.meta.url))).toString()) as {
  inputHex: string;
  cases: { names: string[]; args: string[]; hex: string }[];
};
const input = Buffer.from(reference.inputHex, "hex");

async function run(args: string[], limits?: Partial<FfmpegLimits>) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits }), {
    args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, volume };
}

// Scalar arithmetic is intentional: native SIMD uses different signed-byte math.
for (const fixture of reference.cases) {
  for (const name of fixture.names) {
    it(`matches scalar FFmpeg averaged noise ${name}`, async () => {
      const args = fixture.args.map(arg => name.endsWith("f/a") ? arg.replace("_flags=", "f=") : arg);
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = result.volume.readFileSync("/out") as Buffer;
      assert.equal(output.toString("hex"), fixture.hex);
      if (name === "plain") return;
      assert.notDeepEqual(output.subarray(0, 1024), output.subarray(1024, 2048));
      if (name.startsWith("c")) {
        const selected = Number(name[1]);
        for (let frame = 0; frame < 3; frame++) for (let plane = 0; plane < 4; plane++) {
          const offset = frame * 1024 + plane * 256;
          const actual = output.subarray(offset, offset + 256), source = input.subarray(offset, offset + 256);
          if (plane === selected) assert.notDeepEqual(actual, source);
          else assert.deepEqual(actual, source);
        }
      }
    });
  }
}

it("accepts the native numeric averaged flag", async () => {
  const fixture = reference.cases[1]!;
  const result = await run(fixture.args.map(arg => arg.replace("all_flags=a", "all_flags=8")));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/out").toString("hex"), fixture.hex);
});

for (const limit of ["maxInputBytes", "maxOutputBytes"] as const) {
  it(`accounts for averaged noise ${limit}`, async () => {
    const args = reference.cases[1]!.args;
    const rejected = await run(args, { [limit]: input.length - 1 });
    assert.notEqual(rejected.exitCode, 0);
    assert.ok(rejected.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), rejected.stderr);
    assert.equal(rejected.volume.existsSync("/out"), false);
    const accepted = await run(args, { [limit]: input.length });
    assert.equal(accepted.exitCode, 0, accepted.stderr);
    assert.equal(accepted.volume.readFileSync("/out").toString("hex"), reference.cases[1]!.hex);
  });
}
