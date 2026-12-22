import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: six YUVA444P main frames at 4 fps and three
// secondary frames at 3 fps, with and without repeating the final secondary.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-blend-repeatlast.json.gz", import.meta.url))).toString()) as {
  size: string; args: string[]; inputHex: string; secondHex: string;
  outputs: { repeatlast: number; hex: string }[];
}[];

for (const fixture of fixtures) {
  for (const { repeatlast, hex } of fixture.outputs) {
    test(`bundled blend preserves recorded bytes at ${fixture.size}, repeatlast=${repeatlast}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const main = Buffer.from(fixture.inputHex, "hex"), second = Buffer.from(fixture.secondHex, "hex");
      await writeFuseFile(fs, "/in", main);
      await writeFuseFile(fs, "/in2", second);
      const args = [...fixture.args];
      args[args.indexOf("-filter_complex") + 1] = `[0:v][1:v]blend=all_expr=B:repeatlast=${repeatlast}`;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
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
      assert.deepEqual(output, Buffer.from(hex, "hex"));
      const frameBytes = main.length / 6;
      const secondaryFrames = repeatlast ? [0, 0, 1, 2, 2, 2] : [0, 1, 1, 2, null, null];
      assert.equal(output.length, main.length);
      for (const [frame, secondary] of secondaryFrames.entries()) {
        const source = secondary === null ? main : second;
        const offset = (secondary ?? frame) * frameBytes;
        assert.deepEqual(output.subarray(frame * frameBytes, (frame + 1) * frameBytes),
          source.subarray(offset, offset + frameBytes));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), main);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024, "reserve the bounded WASM heap before processing");
      assert.equal(reserved, 0);
    });
  }
}

test("bundled blend rejects unadmitted memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("blend memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixtures[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled blend stops after an EOF passthrough frame on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!, main = Buffer.from(fixture.inputHex, "hex");
    await writeFuseFile(fs, "/in", main);
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    const args = [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"];
    args[args.indexOf("-filter_complex") + 1] = "[0:v][1:v]blend=all_expr=B:repeatlast=0";
    const controller = new AbortController(), reason = new Error(`stop blend: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.equal(bytes.length, main.length / 6);
        assert.ok(reserved > 0);
        writes++;
        if (writes === 5) {
          assert.deepEqual(Buffer.from(bytes), main.subarray(4 * main.length / 6, 5 * main.length / 6));
          if (stop === "cancel") controller.abort(reason);
        }
      } },
      checkBudget() { if (stop === "budget" && writes === 5) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 5);
    assert.equal(reserved, 0);
  });
}
