import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three limited-range YUV444P frames at 3 fps.
// Each preset changes matrix, transfer and primaries together; the other side stays BT709.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-colorspace-bt2020.json.gz", import.meta.url))).toString()) as {
  size: string; input: string; baselineArgs: string[];
  cases: { option: string; args: string[]; output: string }[];
}[];

for (const fixture of fixtures) {
  test(`bundled colorspace expands BT2020 input and output presets at ${fixture.size}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(fixture.input, "hex");
    await writeFuseFile(fs, "/in", input);
    for (const recording of [{ option: "identity", args: fixture.baselineArgs, output: fixture.input }, ...fixture.cases]) {
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-y", ...recording.args], fs, cwd: "/", env: {},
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
      assert.equal(output.length, input.length);
      assert.deepEqual(output, Buffer.from(recording.output, "hex"), recording.option);
      if (recording.option !== "identity") assert.notDeepEqual(output, input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1, "processing consults the caller budget");
      assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded heap containing frames and colorspace scratch");
      assert.equal(reserved, 0);
    }
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled BT2020 colorspace honors ${stop} refusal`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.input, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop BT2020 colorspace: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[0]!.args.slice(0, -1), "pipe:1"],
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
