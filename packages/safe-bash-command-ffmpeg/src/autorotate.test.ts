import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { Volume } from "memfs";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// FFmpeg 7.0.2-static: eight 16x16 YUV420P frames, with a 90-degree display override.
const input = readFileSync(new URL("./fixtures/autorotate.yuv", import.meta.url));
const rotatedHash = "094401052cc65b10262f63a89e6b4bd0c14aa18740f199a79ec80671e0a57e01";
const inputArgs = ["-f", "rawvideo", "-pixel_format", "yuv420p", "-video_size", "16x16", "-framerate", "5", "-display_rotation", "90"];
const outputArgs = ["-pix_fmt", "yuv420p", "-bitexact", "-f", "rawvideo", "/out"];

it("matches recorded rotated pixels with explicit autorotate and keeps input options scoped", async () => {
  for (const [beforeInput, rotated] of [
    [[], true], [["-noautorotate"], false], [["-autorotate"], true],
    [["-noautorotate", "-autorotate"], true], [["-autorotate", "-noautorotate"], false]
  ] as const) {
    const volume = Volume.fromJSON({ "/in": input });
    const result = await execute(volume, [...inputArgs, ...beforeInput, "-i", "/in", ...outputArgs]);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = volume.readFileSync("/out") as Buffer;
    assert.equal(output.length, 3072);
    if (rotated) assert.equal(createHash("sha256").update(output).digest("hex"), rotatedHash);
    else assert.deepEqual(output, input);
    assert.deepEqual(volume.readFileSync("/in"), input);
  }

  const volume = Volume.fromJSON({ "/in": input });
  const result = await execute(volume, [...inputArgs, "-noautorotate", "-i", "/in",
    ...inputArgs, "-autorotate", "-i", "/in", "-map", "0:v:0", ...outputArgs]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(volume.readFileSync("/out"), input);
});

it("retains cancellation and resource guards during explicit autorotation", async () => {
  const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
  const args = [...inputArgs, "-autorotate", "-i", "/in", ...outputArgs];
  for (const limit of ["maxInputBytes", "maxMemoryBytes", "maxOutputBytes"] as const) {
    const result = await execute(volume, args, createFfmpegCommand({ limits: { [limit]: 1 } }));
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(limit === "maxInputBytes" ? "EFBIG" : limit), result.stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  }
  const reason = new Error("stop autorotation");
  await assert.rejects(execute(volume, args, createFfmpegCommand(), AbortSignal.abort(reason)), error => error === reason);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});

for (const sync of [false, true]) {
  it(`preserves compressed packets with explicit autorotate during stream copy (sync=${sync})`, async () => {
    const mp4 = readFileSync(new URL("./fixtures/rotation-45.mp4", import.meta.url));
    const volume = Volume.fromJSON({ "/in.mp4": mp4 });
    for (const flags of [[], ["-autorotate"]]) {
      const args = ["-y", ...flags, "-i", "/in.mp4", "-c", "copy", flags.length ? "/explicit.mp4" : "/default.mp4"];
      if (sync) {
        assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
          (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
      } else {
        const result = await execute(volume, args);
        assert.equal(result.exitCode, 0, result.stderr);
      }
    }
    assert.deepEqual(volume.readFileSync("/explicit.mp4"), volume.readFileSync("/default.mp4"));
  });

  it(`rejects autorotate after the inputs without replacing output (sync=${sync})`, async () => {
    const volume = Volume.fromJSON({ "/in": input, "/out": "keep" });
    const args = [...inputArgs, "-i", "/in", "-autorotate", ...outputArgs];
    if (sync) {
      assert.equal(evalSyncFfmpeg(args, undefined, path => volume.readFileSync(path) as Buffer,
        (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), undefined);
    } else {
      const result = await execute(volume, args);
      assert.equal(result.exitCode, 234, result.stderr);
      assert.ok(result.stderr.includes("-autorotate must precede an input"), result.stderr);
    }
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

async function execute(volume: Volume, args: string[], command = createFfmpegCommand(), signal = new AbortController().signal) {
  let stderr = "", checks = 0, reserved = 0;
  try {
    const result = await executeWithVolume(command, {
      command: "ffmpeg", ...createCommandArguments(["-v", "error", "-y", ...args]), cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }, volume);
    assert.ok(checks > 0);
    return { ...result, stderr };
  } finally {
    assert.equal(reserved, 0);
  }
}
