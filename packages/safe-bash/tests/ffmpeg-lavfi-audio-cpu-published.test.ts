import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-lavfi-audio-cpu.json" with { type: "json" };

// FFmpeg 7.0.2 recordings; full sine output also records the bundled FFmpeg 8
// oscillator, which retains fractional phase remainders (four one-unit changes).
for (const fixture of fixtures) {
  test(`bundled lavfi ${fixture.name} retains exact audio bytes`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stderr = "", checks = 0, reserved = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.bundledHex ?? fixture.hex, "hex"));
    assert.ok(checks > 1, "checks the execution budget while generating audio");
    assert.equal(reserved, 0);
  });

  for (const stop of ["start", "output"]) {
    test(`bundled lavfi ${fixture.name} rejects exhausted CPU budget at ${stop}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const reason = new Error("audio CPU budget exhausted");
      let outputRequested = false, reserved = 0;
      await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args,
        fs: { ...fs, async lookup(...args: Parameters<typeof fs.lookup>) {
          if (new TextDecoder().decode(args[1]) === "out") outputRequested = true;
          return fs.lookup(...args);
        } },
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() { assert.fail("audio published after CPU budget exhaustion"); } },
        stderr: { async write() {} },
        checkBudget() { if (stop === "start" || outputRequested) throw reason; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      })), error => error === reason);
      assert.equal(reserved, 0, "releases worker memory on rejection");
      if (stop === "output") assert.equal(outputRequested, true);
      if (stop === "start") await assert.rejects(readFuseFile(fs, "/out"));
      else assert.equal((await readFuseFile(fs, "/out")).length, 0, "publishes no audio after exhaustion");
    });
  }
}
