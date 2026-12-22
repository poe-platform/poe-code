import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 stereo PCM16 for real Z-plane zeros .1/.2 and poles .3/.4.
const { inputHex, examples }: {
  inputHex: string; examples: { args: string[]; hex: string }[];
} = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-aiir-serial.json.gz", import.meta.url))).toString());

for (const { args, hex } of examples) {
  const filter = args[args.indexOf("-af") + 1]!;
  test(`bundled ${filter}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(inputHex, "hex");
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
    assert.equal(output.length, 2052);
    assert.deepEqual(output, Buffer.from(hex, "hex"));
    assert.equal(output.subarray(0, 4).toString("hex"), filter.endsWith("process=s") ? "ddefddef" : "73f373f3");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak > 0);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
