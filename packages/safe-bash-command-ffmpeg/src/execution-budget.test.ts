import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

async function render(filter: string, size: number, checkBudget?: () => void, options?: FfmpegCommandsOptions) {
  const audio = ["acopy", "apad=pad_len=4", "areverse", "volume=0.5"].includes(filter);
  const input = Buffer.from(Array.from({ length: size * size }, (_, i) => (37 * i + 71 * Math.floor(i / size)) % 256));
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  const errors: Uint8Array[] = [];
  const execution = executeWithVolume(createFfmpegCommand(options), {
    args: ["-y", "-v", "error", ...(audio
      ? ["-f", "s16le", "-ar", "8000", "-ac", "1", "-i", "/in", "-af", filter, "-f", "s16le"]
      : ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${size}x${size}`, "-i", "/in", "-vf", filter, "-pix_fmt", "gray", "-f", "rawvideo"]), "/out"],
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } },
    ...(checkBudget ? { checkBudget } : {})
  }, volume);
  return { execution, volume, input, errors };
}

for (const filter of ["hflip", "vflip", "transpose", "reverse", "acopy", "apad=pad_len=4", "areverse", "volume=0.5"]) {
  it(`${filter} consults the caller budget before processing input`, async () => {
    const reason = new Error("caller execution exhausted");
    let checks = 0;
    const { execution, volume, errors } = await render(filter, 32, () => { checks++; throw reason; });
    await assert.rejects(execution, error => error === reason);
    assert.equal(checks, 1);
    assert.equal(volume.readFileSync("/out").toString(), "KEEP");
    assert.equal(errors.length, 0);
  });

  it(`${filter} preserves admitted audio and video output`, async () => {
    let checks = 0;
    const control = await render(filter, 32);
    const admitted = await render(filter, 32, () => { checks++; });
    assert.equal((await control.execution).exitCode, 0, Buffer.concat(control.errors).toString());
    assert.equal((await admitted.execution).exitCode, 0, Buffer.concat(admitted.errors).toString());
    assert.ok(checks > 1, "processing must continue checking the caller budget");
    assert.deepEqual(admitted.volume.readFileSync("/out"), control.volume.readFileSync("/out"));
  });
}

for (const size of [32, 64, 128, 256]) {
  it(`hflip preserves exact ${size}x${size} gray pixels with an admitting budget`, async () => {
    const { execution, volume, input } = await render("hflip", size, () => {});
    assert.equal((await execution).exitCode, 0);
    const expected = Buffer.alloc(input.length);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) expected[y * size + x] = input[y * size + size - x - 1]!;
    assert.deepEqual(volume.readFileSync("/out"), expected);
  });
}

it("checks the caller during sustained flip pixel work", async () => {
  const checks = new Map<string, number>();
  for (const size of [32, 256]) for (const filter of ["null", "hflip", "vflip"]) {
    let count = 0;
    const { execution } = await render(filter, size, () => { count++; });
    assert.equal((await execution).exitCode, 0);
    checks.set(`${filter}:${size}`, count);
  }
  for (const filter of ["hflip", "vflip"]) {
    const small = checks.get(`${filter}:32`)! - checks.get("null:32")!;
    const large = checks.get(`${filter}:256`)! - checks.get("null:256")!;
    assert.ok(large > small, `${filter} must checkpoint within a large frame`);
    assert.ok(large < 256, "checkpoints must be batched, not per pixel");
  }
});

for (const filter of ["hflip", "vflip", "transpose", "reverse", "acopy", "apad=pad_len=4", "areverse", "volume=0.5"]) {
  it(`${filter} preserves late caller rejection reasons without publishing output`, async () => {
    const size = filter === "hflip" ? 256 : 32;
    let count = 0;
    const admitted = await render(filter, size, () => { count++; });
    assert.equal((await admitted.execution).exitCode, 0);
    assert.ok(count > 1);
    for (const reason of [new Error("late rejection"), { exhausted: true }, undefined]) {
      for (let stop = 2; stop <= count; stop++) {
        let checks = 0;
        const { execution, volume, errors } = await render(filter, size, () => { if (++checks === stop) throw reason; });
        await assert.rejects(execution, error => error === reason);
        assert.equal(volume.readFileSync("/out").toString(), "KEEP");
        assert.equal(errors.length, 0);
      }
    }
  });
}

it("retains local frame limits alongside the caller budget", async () => {
  let checks = 0;
  const { execution, volume, errors } = await render("hflip", 32, () => { checks++; }, { limits: { maxPixelsPerFrame: 16 } });
  assert.notEqual((await execution).exitCode, 0);
  assert.ok(checks > 0);
  assert.match(Buffer.concat(errors).toString(), /maxPixelsPerFrame/);
  assert.equal(volume.readFileSync("/out").toString(), "KEEP");
});

it("retains the local CPU limit alongside an admitting caller budget", async () => {
  let checks = 0;
  const { execution, volume } = await render("hflip", 32, () => { checks++; }, { limits: { maxCpuMs: -1 } });
  await assert.rejects(execution, { name: "MediaLimitExceededError", limitName: "maxCpuMs" });
  assert.equal(checks, 1);
  assert.equal(volume.readFileSync("/out").toString(), "KEEP");
});
