import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2: two YUV444P frames reduced from 16x12 and 24x16
// to 12x8, with none/ordered dithering using both dither and d.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-zscale-ordered.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; input: string; output: string;
}[];

for (const fixture of fixtures) {
  test(`bundled zscale matches native ordered quantization: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.input, "hex");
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
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2 * 12 * 8 * 3);
    assert.deepEqual(output, Buffer.from(fixture.output, "hex"));
    if (fixture.name.includes("/active/")) {
      const baseline = fixtures.find(item => item.name === fixture.name.replace("/active/", "/base/"))!;
      const plain = Buffer.from(baseline.output, "hex");
      const changed = output.filter((value, index) => value !== plain[index]);
      assert.ok(changed.length > 0, "ordered dithering changes quantization");
      if (fixture.name.startsWith("yuv444p/16/")) assert.equal(changed.length, 129);
      assert.ok(output.every((value, index) => Math.abs(value - plain[index]!) <= 1));
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "processing consults the caller budget");
    assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded heap containing frames and zimg scratch");
    assert.equal(reserved, 0);
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled ordered zscale honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[1]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop ordered zscale: ${stop}`);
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
