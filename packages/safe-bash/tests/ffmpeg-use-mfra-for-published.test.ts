import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, ffmpegCommands, type FfmpegLimits } from "../src/commands/ffmpeg/index.js";
import { Shell } from "../src/shell/index.js";

// FFmpeg 7.0.2 recordings: twelve 16x16 H.264 B-frames at 4 fps.
// MFRA, no trailer, and independently offset SIDX distinguish each clock source.
// Keep all packet timestamps, sizes and checksums; no native tools run in tests.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-use-mfra-for.json.gz", import.meta.url))).toString()) as {
  inputs: Record<string, string>;
  cases: { name: string; fixture: string; options: string[]; rows: string[] }[];
};

async function run(fixture: string, options: string[], limits?: Partial<FfmpegLimits>) {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.from(fixtures.inputs[fixture]!, "hex");
  let stderr = "", reserved = 0, budgetChecks = 0;
  try {
    await writeFuseFile(fs, "/in.mp4", input);
    await writeFuseFile(fs, "/out", Buffer.from("keep"));
    const result = await createFfmpegCommand({ limits: {
      maxInputBytes: input.length, maxFileBytes: 4096, maxOutputBytes: 4096,
      timeoutMs: 10000, ...limits
    } }).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-copyts", ...options, "-i", "/in.mp4",
        "-map", "0:v", "-c:v", "copy", "-f", "framecrc", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { budgetChecks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
    assert.ok(budgetChecks > 0);
    assert.equal(reserved, 0);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
    return { result, stderr, output };
  } finally { await fs.destroy(); }
}

for (const fixture of fixtures.cases) {
  test(`bundled FFmpeg fragmented MOV clock: ${fixture.name}`, async () => {
    const { result, stderr, output } = await run(fixture.fixture, fixture.options);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.ok(output.includes("#tb 0: 1/16384\n"), output);
    assert.deepEqual(output.trim().split("\n").filter(line => !line.startsWith("#")), fixture.rows);
  });
}

for (const [alias, mode] of [["-1", "auto"], ["1", "dts"], ["2", "pts"]]) {
  test(`bundled FFmpeg use_mfra_for=${alias} selects ${mode}`, async () => {
    const { result, stderr, output } = await run("mfra", ["-use_mfra_for", alias!]);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output.trim().split("\n").filter(line => !line.startsWith("#")),
      fixtures.cases.find(fixture => fixture.name === `mfra-mfra-${mode}-crc`)!.rows);
  });
}

test("Shell resets use_mfra_for for the next MOV input", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  const input = Buffer.from(fixtures.inputs.mfra!, "hex");
  try {
    await writeFuseFile(fs, "/in.mp4", input);
    const result = await shell.exec("ffmpeg -v error -copyts -use_mfra_for dts -i /in.mp4 -i /in.mp4 -map 0:v -map 1:v -c:v copy -f framecrc /out");
    assert.equal(result.exitCode, 0, result.stderr);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/out"));
    const rows = output.trim().split("\n").filter(line => !line.startsWith("#"));
    for (const [stream, mode] of ["dts", "auto"].entries()) {
      assert.ok(output.includes(`#tb ${stream}: 1/16384\n`), output);
      assert.deepEqual(rows.filter(line => line.startsWith(`${stream},`)),
        fixtures.cases.find(fixture => fixture.name === `mfra-mfra-${mode}-crc`)!.rows
          .map(line => `${stream}${line.slice(1)}`));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

for (const mode of ["dts", "pts"]) {
  test(`bundled FFmpeg use_mfra_for=${mode} honors input limits`, async () => {
    const { result, stderr, output } = await run("mfra", ["-use_mfra_for", mode],
      { maxInputBytes: fixtures.inputs.mfra!.length / 2 - 1 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("input limit exceeded"), stderr);
    assert.equal(output, "keep");
  });

  test(`bundled FFmpeg use_mfra_for=${mode} honors output limits`, async () => {
    const { result, stderr, output } = await run("mfra", ["-use_mfra_for", mode], { maxFileBytes: 32 });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("file write limit exceeded"), stderr);
    assert.ok(Buffer.byteLength(output) <= 32);
  });

  for (const stop of ["cpu", "memory"]) {
    test(`bundled FFmpeg use_mfra_for=${mode} honors ${stop} refusal`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixtures.inputs.mfra!, "hex");
      await writeFuseFile(fs, "/in.mp4", input);
      await writeFuseFile(fs, "/out", Buffer.from("keep"));
      const reason = new Error(`${stop} budget exhausted`);
      await assert.rejects(async () => createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "error", "-y", "-copyts", "-use_mfra_for", mode, "-i", "/in.mp4",
          "-c:v", "copy", "-f", "framecrc", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
        checkBudget() { if (stop === "cpu") throw reason; },
        memoryBudget: { reserve() {
          if (stop === "memory") throw reason;
          return () => {};
        } }
      }), error => error === reason);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), input);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "keep");
    });
  }
}

for (const value of ["invalid", "-2", "3"]) {
  test(`bundled FFmpeg rejects use_mfra_for=${value}`, async () => {
    const { result, stderr, output } = await run("mfra", ["-use_mfra_for", value]);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("use_mfra_for"), stderr);
    assert.equal(output, "keep");
  });
}
