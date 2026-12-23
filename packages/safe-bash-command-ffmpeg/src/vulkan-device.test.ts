import assert from "node:assert/strict";
import { mock, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "./index.js";
import recorded from "./vulkan-device-cases.json" with { type: "json" };

const rawInput = ["-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "16x16",
  "-framerate", "4", "-i", "in.raw"];
const rawOutput = ["-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "out.raw"];
for (const entry of [...recorded.cases,
  { name: "device selector resets for the next input", exitCode: 0, stderr: "",
    args: ["-y", "-hwaccel_device", "1", ...rawInput, "-hwaccel", "vulkan", ...rawInput,
      "-map", "1:v:0", ...rawOutput] },
  { name: "acceleration resets for the next input", exitCode: 0, stderr: "",
    args: ["-y", "-hwaccel", "vulkan", ...rawInput, "-hwaccel_device", "1", ...rawInput,
      "-map", "1:v:0", ...rawOutput] },
  { name: "stream copy does not initialize a decoder", exitCode: 0, stderr: "",
    args: ["-y", "-hwaccel", "vulkan", "-hwaccel_device", "1", ...rawInput,
      "-c:v", "copy", ...rawOutput] },
  { name: "missing acceleration argument", exitCode: 234,
    stderr: "Missing argument for option 'hwaccel'", args: ["-hwaccel"] }
]) {
  test(`software Vulkan device: ${entry.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from(Buffer.from(recorded.inputHex, "hex"));
    const sentinel = new TextEncoder().encode("KEEP");
    try {
      await writeFuseFile(fs, "/in.raw", input);
      await writeFuseFile(fs, "/out.raw", sentinel);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: entry.args, fs, cwd: "/", env: {},
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, entry.exitCode, stderr);
      assert.ok(stderr.includes(entry.stderr), stderr);
      assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), entry.exitCode ? sentinel : input);
    } finally { await fs.destroy(); }
  });
}

for (const failure of ["memory", "cpu", "output", "cancel"] as const) {
  test(`software Vulkan preserves ${failure} admission`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Uint8Array.from(Buffer.from(recorded.inputHex, "hex"));
    const sentinel = new TextEncoder().encode("KEEP");
    const controller = new AbortController();
    const reason = new Error("stop Vulkan input");
    let ticks = 0;
    const clock = failure === "cpu" ? mock.method(Date, "now", () => ticks++ * 100) : undefined;
    try {
      await writeFuseFile(fs, "/in.raw", input);
      await writeFuseFile(fs, "/out.raw", sentinel);
      if (failure === "cancel") controller.abort(reason);
      let stderr = "";
      const execution = createFfmpegCommand({ limits: {
        maxMemoryBytes: failure === "memory" ? 1 : 8388608,
        maxCpuMs: failure === "cpu" ? 1 : 2000,
        maxOutputBytes: failure === "output" ? 2047 : 131072
      } }).execute({
        command: "ffmpeg", args: ["-y", "-hwaccel", "vulkan", "-hwaccel_device", "0",
          ...rawInput, "-vf", "null", ...rawOutput],
        fs, cwd: "/", env: {}, signal: controller.signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      if (failure === "cancel") await assert.rejects(async () => execution, error => error === reason);
      else if (failure === "cpu") await assert.rejects(async () => execution, { limitName: "maxCpuMs" });
      else {
        assert.notEqual((await execution).exitCode, 0, stderr);
        const limit = { memory: "maxMemoryBytes", cpu: "maxCpuMs", output: "maxOutputBytes" }[failure];
        assert.ok(stderr.includes(`Resource limit exceeded for ${limit}`), stderr);
      }
      assert.deepEqual(await readFuseFile(fs, "/in.raw"), input);
      assert.deepEqual(await readFuseFile(fs, "/out.raw"), sentinel);
    } finally {
      clock?.mock.restore();
      await fs.destroy();
    }
  });
}
