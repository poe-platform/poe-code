import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: five 12x8 YUVA444P frames, Y histograms of width four.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-thistogram-slide.json.gz", import.meta.url))).toString()) as {
  mode: string; args: string[]; input: string; output: string;
}[];

for (const fixture of fixtures) {
  test(`bundled thistogram preserves every emitted ${fixture.mode} history`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.input, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() { assert.fail("unexpected stdout"); } },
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
    assert.equal(output.length, 5 * 4 * 256 * 4);
    assert.deepEqual(output, Buffer.from(fixture.output, "hex"));
    // Independently check the fifth Y plane: scroll retains frames 2..5,
    // while replace wraps to column zero and retains frames 5,2,3,4.
    const history = fixture.mode === "scroll" ? [1, 2, 3, 4] : [4, 1, 2, 3];
    for (const [column, frame] of history.entries()) {
      const bins = new Uint32Array(256);
      for (const value of input.subarray(frame * 384, frame * 384 + 96)) bins[value]!++;
      const maximum = Math.max(...bins);
      for (let value = 0; value < 256; value++) {
        assert.equal(output[4 * 4096 + (255 - value) * 4 + column], Math.round(255 * bins[value]! / maximum));
      }
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "processing consults the caller budget");
    assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded heap containing history and output copies");
    assert.equal(reserved, 0);
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled scrolling thistogram honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures.find(value => value.mode === "scroll")!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop scrolling thistogram: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "cpu" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) {
        if (stop === "memory") throw reason;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    })), error => error === reason);
    assert.equal(writes, stop === "memory" ? 0 : 1);
    assert.equal(allocations, 0);
    assert.equal(reserved, 0);
  });
}
