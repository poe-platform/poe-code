import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Complete FFmpeg 7.0.2 recordings for one 16x12 YUV444P frame: green
// graticule names versus white and black reference points. Both native runs agree.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vectorscope-flags.json.gz", import.meta.url))).toString()) as {
  inputHex: string; cases: { args: string[]; expectedHex: string }[];
};
const input = Buffer.from(fixture.inputHex, "hex");

for (const option of ["flags", "f"]) {
  test(`bundled vectorscope selects graticule names and reference points with ${option}`, async () => {
    const outputs: Buffer[] = [];
    for (const { args, expectedHex } of fixture.cases) {
      const fs = createMemoryFuseFileSystem();
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: args.map(arg => arg.replace("flags=", `${option}=`)),
          fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          } }
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        const output = Buffer.from(await readFuseFile(fs, "/out"));
        assert.equal(output.length, 256 * 256 * 3);
        assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1, "rendering must consult the caller budget");
        assert.ok(peak >= 512 * 1024 * 1024, "reserve the WASM heap containing the plot");
        assert.equal(reserved, 0);
        outputs.push(output);
      } finally { await fs.destroy(); }
    }
    const [names, points] = outputs as [Buffer, Buffer];
    assert.equal(points.filter((value, index) => value !== names[index]).length, 756);
  });
}

test("bundled RGB vectorscope is unchanged by YUV graticule flags", async () => {
  let baseline: Buffer | undefined;
  for (const { args } of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", input);
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: args.map(arg => arg === "yuv444p" ? "rgb24" : arg),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 256 * 256 * 3);
      baseline ??= output;
      assert.deepEqual(output, baseline);
    } finally { await fs.destroy(); }
  }
});

for (const budget of ["memory", "cpu"]) {
  test(`bundled vectorscope reference points honor ${budget} refusal`, async () => {
    const fs = createMemoryFuseFileSystem();
    const reason = new Error(`${budget} budget refused`);
    let reserved = 0, writes = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: [...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stderr: { async write() {} },
        stdout: { async write() { writes++; } },
        checkBudget() { if (budget === "cpu" && writes) throw reason; },
        memoryBudget: { reserve(bytes) {
          if (budget === "memory") throw reason;
          reserved += bytes;
          return () => { reserved -= bytes; };
        } }
      })), error => error === reason);
      assert.equal(writes, budget === "memory" ? 0 : 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
