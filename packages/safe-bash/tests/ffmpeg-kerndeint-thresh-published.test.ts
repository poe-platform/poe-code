import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 YUV420P frames at motion thresholds 10 and 255.
const recording: { inputHex: string; cases: { args: string[]; outputHex: string }[] } = JSON.parse(
  gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-kerndeint-thresh.json.gz", import.meta.url))).toString()
);

test("bundled kerndeint gates temporal interpolation at the selected threshold", async () => {
  const input = Buffer.from(recording.inputHex, "hex");
  const outputs: Buffer[] = [];
  for (const { args, outputHex } of recording.cases) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) {
          reserved += bytes;
          peak = Math.max(peak, reserved);
          return () => { reserved -= bytes; };
        } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.equal(output.length, 12 * 32 * 32 * 3 / 2);
      assert.deepEqual(output, Buffer.from(outputHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1, "meters processing");
      assert.ok(peak > 0, "reserves runtime memory");
      assert.equal(reserved, 0, "releases runtime memory");
      outputs.push(output);
    } finally { await fs.destroy(); }
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 1869);
});
