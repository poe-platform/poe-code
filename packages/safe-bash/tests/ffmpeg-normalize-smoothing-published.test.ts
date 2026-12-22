import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three RGB24 frames, with smoothing=0 and smoothing=2.
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-normalize-smoothing.json.gz", import.meta.url
))).toString()) as { size: string; args: string[]; inputHex: string; baselineHex: string; expectedHex: string }[];

for (const fixture of cases) {
  test(`bundled normalize smooths channel extrema across three ${fixture.size} frames`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.inputHex, "hex");
    const baseline = Buffer.from(fixture.baselineHex, "hex");
    const smoothed = Buffer.from(fixture.expectedHex, "hex");
    const [width, height] = fixture.size.split("x").map(Number);
    const frameBytes = width! * height! * 3;
    assert.equal(input.length, frameBytes * 3);
    assert.deepEqual(smoothed.subarray(0, frameBytes), baseline.subarray(0, frameBytes));
    assert.equal(smoothed.reduce((count, byte, index) => count + Number(byte !== baseline[index]), 0),
      fixture.size === "16x12" ? 706 : 0);
    await writeFuseFile(fs, "/in", input);
    for (const [filter, expected] of [
      ["null", input], ["normalize=smoothing=0", baseline], ["normalize=smoothing=2", smoothed]
    ] as const) {
      const args = [...fixture.args];
      args[args.indexOf("-vf") + 1] = filter;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...args], fs, cwd: "/", env: {},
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
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected, filter);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak > input.length, "admits runtime and frame storage");
      assert.ok(checks > 1, "checks the execution budget while processing");
      assert.equal(reserved, 0, "releases runtime memory");
    }
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled normalize smoothing honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop normalize smoothing: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0, reservations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "cpu" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        reservations++;
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.ok(reservations > 0);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}
