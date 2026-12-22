import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import type { CommandContext } from "safe-bash-contracts/command";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";

const input = Buffer.from(Array.from({ length: 192 }, (_, index) => index % 96));
// Recorded FFmpeg 7.0.2-static output for two 8x8 YUV420P frames at 2 fps.
const rows = [
  "out=  0 st=  0 frame=     0 q= -0.0 f_size=     96 s_size=        0KiB time= 0.010 br=     1.5kbits/s avg_br=     0.0kbits/s type= ?\n",
  "out=  0 st=  0 frame=     1 q= -0.0 f_size=     96 s_size=        0KiB time= 0.500 br=     1.5kbits/s avg_br=     1.5kbits/s type= ?\n"
];

async function run(args: string[] = [], options: FfmpegCommandsOptions = {}, target = "/side",
  context: Partial<Omit<CommandContext, "fs">> = {}, configure?: Parameters<typeof executeWithVolume>[3]) {
  const volume = Volume.fromJSON({ "/in": input, "/side": "old statistics\n" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-y", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-vstats_file", target, ...args, "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    ...context
  }, volume, configure);
  return { ...result, volume, stderr };
}

it("writes native video statistics to the selected virtual file and preserves media bytes", async () => {
  const result = await run([], { limits: { maxOutputBytes: 131072, maxMemoryBytes: 8388608, maxCpuMs: 2000 } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
  assert.equal(result.volume.readFileSync("/side", "utf8"), rows.join(""));
});

for (const version of ["1", "2"]) {
  it(`selects version ${version} video statistics without changing media bytes`, async () => {
    const result = await run(["-vstats_version", version]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(result.volume.readFileSync("/out"), input);
    // Version 1 of the recorded FFmpeg 7.0.2 output omits only the out/st prefix.
    assert.equal(result.volume.readFileSync("/side", "utf8"), rows.map(row =>
      version === "1" ? row.slice("out=  0 st=  0 ".length) : row).join(""));
  });
}

it("accepts the global statistics version before the input without enabling statistics", async () => {
  const result = await run([], {}, "/side", {
    args: ["-y", "-vstats_version", "1", "-f", "rawvideo", "-video_size", "8x8",
      "-pixel_format", "yuv420p", "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"]
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.volume.readFileSync("/out"), input);
  assert.equal(result.volume.readFileSync("/side", "utf8"), "old statistics\n");
});

for (const value of ["", "one", "1.5", "2147483648", "-2147483649"]) {
  it(`rejects invalid statistics version ${JSON.stringify(value)} before writing files`, async () => {
    const result = await run(["-vstats_version", value]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("vstats_version"), result.stderr);
    assert.equal(result.volume.existsSync("/out"), false);
    assert.equal(result.volume.readFileSync("/side", "utf8"), "old statistics\n");
  });
}

it("rejects a missing statistics version", async () => {
  const result = await run([], {}, "/side", { args: ["-vstats_version"] });
  assert.equal(result.exitCode, 234);
  assert.ok(result.stderr.includes("vstats_version"), result.stderr);
});

it("keeps output indices and restarts frame counters across outputs", async () => {
  const result = await run(["-frames:v", "1", "-f", "rawvideo", "/first"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.readFileSync("/side", "utf8"), rows[0] + rows.join("").replaceAll("out=  0", "out=  1"));
});

for (const flags of [["-c:v", "copy"], ["-frames:v", "0"]]) {
  it(`does not write encoded-frame statistics for ${flags.join(" ")}`, async () => {
    const result = await run(flags);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.volume.readFileSync("/side", "utf8"), "old statistics\n");
  });
}

it("reports virtual statistics destination failures", async () => {
  const result = await run([], {}, "/missing/side");
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("ENOENT"), result.stderr);
});

it("counts statistics against the configured output limit", async () => {
  const result = await run(["-vstats_version", "1"], { limits: { maxOutputBytes: input.length } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("maxOutputBytes"), result.stderr);
});

it("uses encoded packet sizes after pixel-format conversion", async () => {
  const result = await run(["-pix_fmt", "rgb24"], {}, "side");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.volume.statSync("/out").size, 384);
  assert.equal(result.volume.readFileSync("/side", "utf8"), rows.join("")
    .replaceAll("f_size=     96", "f_size=    192").replaceAll("1.5kbits/s", "3.1kbits/s"));
});

it("preserves cancellation during statistics creation and releases memory reservations", async () => {
  const controller = new AbortController();
  const reason = new Error("stop statistics");
  let reserved = 0;
  await assert.rejects(run(["-vstats_version", "1"], {}, "/side", {
    signal: controller.signal,
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  }, memory => observeFiles(memory, { create(path) { if (path === "/side") controller.abort(reason); } })),
  error => error === reason);
  assert.equal(reserved, 0);
});

it("retains parent CPU budget failures and releases memory reservations", async () => {
  const reason = new Error("CPU budget exhausted");
  let writingStats = false, reserved = 0;
  await assert.rejects(run(["-vstats_version", "1"], {}, "/side", {
    checkBudget() { if (writingStats) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  }, memory => observeFiles(memory, { create(path) { if (path === "/side") writingStats = true; } })),
  error => error === reason);
  assert.equal(writingStats, true);
  assert.equal(reserved, 0);
});

it("rejects a missing statistics filename", async () => {
  const result = await run([], {}, "/side", { args: ["-vstats_file"] });
  assert.equal(result.exitCode, 234);
  assert.ok(result.stderr.includes("Missing argument"), result.stderr);
});
