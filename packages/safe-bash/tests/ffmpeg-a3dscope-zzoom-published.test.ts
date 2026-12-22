import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: 64 stereo samples, eight RGBA frames, tilted camera.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-a3dscope-zzoom.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; outputHex: string }[];

test("bundled a3dscope applies depth zoom before tilted-camera projection", async t => {
  const outputs: Buffer[] = [];
  for (const fixture of cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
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
    assert.equal(result.exitCode, 0, `${fixture.name}: ${stderr}`);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 8 * 32 * 32 * 4);
    assert.deepEqual(output, Buffer.from(fixture.outputHex, "hex"), fixture.name);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= input.length + output.length);
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((changed, byte, index) =>
    changed + Number(byte !== outputs[1]![index]), 0), 1597);
});
