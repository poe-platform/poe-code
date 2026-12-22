import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-segment-relative-timestamps.json" with { type: "json" };

// Recorded FFmpeg 7.0.2: 0.25|+0.5|+1 cuts at frames 1, 3, 6 at 4 fps.
for (const recorded of fixture.cases) {
  test(`bundled ${recorded.name} preserves native timestamps and checksums`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: recorded.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const lines = Buffer.from(await readFuseFile(fs, "/out")).toString().trim().split("\n");
    assert.ok(lines.includes(`#tb 0: ${recorded.timebase}`));
    assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)), recorded.packets);
    for (const packet of recorded.packets) {
      let a = 0, b = 0;
      for (const byte of input.subarray(packet[2]! * 64, (packet[2]! + 1) * 64)) {
        a = (a + byte) % 65521;
        b = (b + a) % 65521;
      }
      assert.equal(b * 65536 + a, packet[5]);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
