import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: two RGBA frames at 16x16 and 24x24.
// Expanding the spill map scales the blue contribution by (1-mix)*(1-expand).
const cases = JSON.parse(gunzipSync(readFileSync(new URL(
  "./fixtures/ffmpeg-despill-expand.json.gz", import.meta.url
))).toString()) as { name: string; args: string[]; inputHex: string; expectedHex: string }[];

for (const fixture of cases) {
  for (const control of fixture.args.includes("despill=expand=0.1") ? [true, false] : [false]) {
    test(`bundled despill ${control ? "null control" : "spill expansion"}: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      const args = [...fixture.args];
      if (control) args[args.indexOf("-vf") + 1] = "null";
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
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, control ? input : Buffer.from(fixture.expectedHex, "hex"));
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      for (let offset = 0; offset < input.length; offset += 4) {
        assert.equal(output[offset], input[offset], "red remains unchanged");
        assert.equal(output[offset + 2], input[offset + 2], "blue remains unchanged");
        assert.equal(output[offset + 3], input[offset + 3], "alpha remains unchanged");
      }
      if (!control) {
        assert.equal(input[1], 59);
        assert.equal(output[1], args.includes("despill=expand=0.8") ? 18 : 53);
      }
      assert.ok(peak >= 512 * 1024 * 1024, "reserves the bounded worker heap, including frames and scratch storage");
      assert.ok(checks > 1, "checks the execution budget while processing");
      assert.equal(reserved, 0, "releases runtime memory");
    });
  }
}

test("bundled despill rejects memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("despill memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  await assert.rejects(readFuseFile(fs, "/out"));
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled despill stops between output frames on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[1]!;
    const input = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    const controller = new AbortController(), reason = new Error(`stop despill: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.deepEqual(Buffer.from(bytes), Buffer.from(fixture.expectedHex, "hex").subarray(0, input.length / 2));
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
