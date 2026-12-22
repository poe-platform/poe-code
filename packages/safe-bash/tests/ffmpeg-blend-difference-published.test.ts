import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 YUVA444P recordings: six main frames at 4 fps and three
// secondary frames at 3 fps. Framesync selects secondary frames 0,0,1,2,2,2.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-blend-difference.json.gz", import.meta.url))).toString()) as {
  size: string; args: string[]; inputHex: string; secondHex: string;
  outputs: { mode: string; hex: string }[];
}[];

for (const fixture of fixtures) {
  for (const { mode, hex } of [...fixture.outputs, { mode: "null", hex: fixture.inputHex }]) {
    test(`bundled blend preserves recorded YUVA bytes: ${fixture.size} ${mode}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex"), second = Buffer.from(fixture.secondHex, "hex");
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", second);
      const args = [...fixture.args];
      args[args.indexOf("-filter_complex") + 1] = mode === "null" ? "[0:v]null" : `[0:v][1:v]blend=${mode}`;
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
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
      const planeBytes = input.length / (6 * 4);
      for (const [frame, secondary] of [0, 0, 1, 2, 2, 2].entries()) {
        for (let plane = 0; plane < 4; plane++) {
          const selected = mode === "all_mode=difference" || mode === `c${plane}_mode=difference`;
          for (let pixel = 0; pixel < planeBytes; pixel++) {
            const index = (frame * 4 + plane) * planeBytes + pixel;
            const a = input[index]!;
            const b = second[(secondary * 4 + plane) * planeBytes + pixel]!;
            assert.equal(output[index], selected ? Math.abs(a - b) : a);
          }
        }
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), second);
      assert.ok(checks > 1);
      assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded WASM heap before processing");
      assert.equal(reserved, 0);
    });
  }
}

test("bundled blend admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("blend memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixtures[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled blend stops between output frames on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/in2", Buffer.from(fixture.secondHex, "hex"));
    const controller = new AbortController(), reason = new Error(`stop blend: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "-flush_packets", "1", "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(), stderr: { async write() {} },
      stdout: { async write(bytes) {
        assert.equal(bytes.length, Buffer.from(fixture.inputHex, "hex").length / 6);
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
