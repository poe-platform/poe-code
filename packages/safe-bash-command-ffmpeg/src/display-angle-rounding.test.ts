import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import sharp from "sharp";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/display-angle-rounding.json" with { type: "json" };

async function run(inputHex: string, before: string[] = [], after: string[] = [],
  output = "/out.png", options: FfmpegCommandsOptions = {}) {
  const input = Buffer.from(inputHex, "hex");
  const volume = Volume.fromJSON({ "/in.mp4": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-v", "error", "-y", ...before, "-i", "/in.mp4", ...after,
      ...(output.endsWith(".png") ? ["-frames:v", "1", "-c:v", "png", "-pix_fmt", "gray"] : []), output],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.deepEqual(volume.readFileSync("/in.mp4"), input);
  return { ...result, stderr, volume, output };
}

async function pixels(result: Awaited<ReturnType<typeof run>>) {
  assert.equal(result.exitCode, 0, result.stderr);
  return sharp(result.volume.readFileSync(result.output) as Buffer).greyscale().raw().toBuffer({ resolveWithObject: true });
}

for (const entry of fixture.cases) {
  it(`matches native automatic PNG pixels for display rotation ${entry.name}`, async () => {
    const { data, info } = await pixels(await run(entry.inputHex));
    assert.deepEqual([info.width, info.height, info.channels], [entry.width, entry.height, 1]);
    assert.equal(data.toString("hex"), entry.grayHex);
  });

  if (!entry.explicit) continue;
  it(`preserves native unrotated pixels for ${entry.name} with -noautorotate`, async () => {
    const { data } = await pixels(await run(entry.inputHex, ["-noautorotate"]));
    assert.equal(data.toString("hex"), fixture.noautoGrayHex);
  });

  for (const explicit of entry.explicit) {
    it(`matches native explicit rotate=${explicit.angle} with ${entry.name} display metadata disabled`, async () => {
      const { data } = await pixels(await run(entry.inputHex, ["-noautorotate"], ["-vf", `rotate=${explicit.angle}*PI/180`]));
      assert.equal(data.toString("hex"), explicit.grayHex);
    });
  }

  it(`keeps explicit fractional rotate precision for ${entry.name}`, async () => {
    const angle = entry.name === "32.5" ? 327.5 : 32.5;
    const { data } = await pixels(await run(entry.inputHex, ["-noautorotate"], ["-vf", `rotate=${angle}*PI/180`]));
    for (const explicit of entry.explicit) assert.notEqual(data.toString("hex"), explicit.grayHex);
  });

  it(`copies all nine fractional display coefficients and packets exactly for ${entry.name}`, async () => {
    const result = await run(entry.inputHex, [], ["-c", "copy"], "/out.mp4");
    assert.equal(result.exitCode, 0, result.stderr);
    const original = parseMp4(Buffer.from(entry.inputHex, "hex")).tracks[0]!;
    const copied = parseMp4(result.volume.readFileSync(result.output) as Buffer).tracks[0]!;
    assert.equal(original.matrix!.length, 9);
    assert.deepEqual(copied.matrix, original.matrix);
    assert.deepEqual(copied.samples.map(sample => sample.data), original.samples.map(sample => sample.data));
  });
}

for (const [limits, message] of [
  [{ maxMemoryBytes: 1 }, "maxMemoryBytes"],
  [{ maxInputBytes: 1 }, "EFBIG"],
  [{ maxOutputBytes: 1 }, "maxOutputBytes"]
] as const) {
  it(`enforces ${Object.keys(limits)[0]} during fractional autorotation`, async () => {
    const result = await run(fixture.cases[0]!.inputHex, [], [], "/out.png", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(message), result.stderr);
    assert.equal(result.volume.existsSync(result.output), false);
  });
}

it("enforces the CPU limit during fractional autorotation", async () => {
  await assert.rejects(run(fixture.cases[0]!.inputHex, [], [], "/out.png", { limits: { maxCpuMs: -1 } }), { limitName: "maxCpuMs" });
});
