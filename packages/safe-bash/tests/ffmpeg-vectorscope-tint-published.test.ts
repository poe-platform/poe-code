import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: one 16x12 YUV444P frame, plotted at 256x256.
const fixture = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-vectorscope-tint.json.gz", import.meta.url))).toString()) as {
  inputHex: string; args: string[]; hashes: Record<string, string>;
};

test("bundled vectorscope tints only plotted YUV samples, including aliases", async () => {
  const input = Buffer.from(fixture.inputHex, "hex");
  let baseline: Buffer | undefined;
  for (const [option, hash] of Object.entries(fixture.hashes)) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = `vectorscope=${option}`;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          assert.ok(checks > 0, "check the caller budget before admitting memory");
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const planeSize = 256 * 256;
      assert.equal(output.length, planeSize * 3);
      assert.equal(createHash("sha256").update(output).digest("hex"), hash, option);
      baseline ??= output;
      assert.deepEqual(output.subarray(0, planeSize), baseline.subarray(0, planeSize), "tint preserves luma");
      const [name, value] = option.split("=");
      const tint = Math.trunc(0.5 * (Number(value) + 1) * 255);
      const u = name === "tint0" || name === "t0" ? tint : 127;
      const v = name === "tint1" || name === "t1" ? tint : 127;
      let plotted = 0, changed = 0;
      for (let pixel = 0; pixel < planeSize; pixel++) {
        const hit = output[pixel]! > 0;
        if (hit) plotted++;
        assert.equal(output[planeSize + pixel], hit ? u : 128, `${option}: U at ${pixel}`);
        assert.equal(output[planeSize * 2 + pixel], hit ? v : 128, `${option}: V at ${pixel}`);
        changed += Number(output[planeSize + pixel] !== baseline[planeSize + pixel]);
        changed += Number(output[planeSize * 2 + pixel] !== baseline[planeSize * 2 + pixel]);
      }
      assert.equal(plotted, 122);
      assert.equal(changed, Number(value) === 0 ? 0 : 122, option);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1, "keep consulting the caller CPU budget");
      assert.ok(peak >= 512 * 1024 * 1024, "account for the WASM heap and plot storage");
      assert.equal(reserved, 0, "release runtime and plot memory");
    } finally {
      await fs.destroy();
    }
  }
});
