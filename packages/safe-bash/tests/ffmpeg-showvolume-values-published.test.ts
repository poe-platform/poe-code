import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-showvolume-values.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 RGBA bytes: v=0/1 with channel names disabled (t=0).
// Eight frames update the numerical levels while retaining both bars and their separator.
test("bundled showvolume draws numerical levels independently of channel names", async t => {
  const outputs: Buffer[] = [];
  for (const fixture of fixtures) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(fixture.native, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peakReserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peakReserved = Math.max(peakReserved, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 8 * 128 * 41 * 4);
    assert.equal(Buffer.compare(output, expected), 0, `${fixture.name}: native RGBA bytes`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "CPU budget remains checked");
    assert.ok(peakReserved >= 512 * 1024 * 1024, "worker heap containing live frames is accounted");
    assert.equal(reserved, 0, "runtime memory is released");
    outputs.push(output);
  }
  assert.equal(outputs[0]!.reduce((count, byte, index) => count + Number(byte !== outputs[1]![index]), 0), 6760);
});
