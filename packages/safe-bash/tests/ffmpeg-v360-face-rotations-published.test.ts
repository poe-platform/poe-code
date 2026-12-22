import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three gray frames per size, six c3x2 faces in
// rludfb order, with zero rotations, in_frot=123012, and out_frot=230123.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-v360-face-rotations.json.gz", import.meta.url))).toString()) as {
  faceSize: number; inputHex: string;
  cases: { name: string; args: string[]; expectedHex: string }[];
}[];

for (const fixture of fixtures) {
  test(`bundled v360 rotates each cubemap face independently at size ${fixture.faceSize}`, async t => {
    const input = Buffer.from(fixture.inputHex, "hex");
    for (const recording of fixture.cases) {
      await t.test(recording.name, async t => {
        const fs = createMemoryFuseFileSystem();
        t.after(() => fs.destroy());
        await writeFuseFile(fs, "/in", input);
        let stderr = "", reserved = 0, peak = 0, checks = 0;
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args: recording.args, fs, cwd: "/", env: {},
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
        assert.equal(output.length, fixture.faceSize ** 2 * 6 * 3);
        assert.deepEqual(output, Buffer.from(recording.expectedHex, "hex"));
        if (recording.name === "identity") assert.deepEqual(output, input);
        else assert.notDeepEqual(output, input);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1, "processing must consult the caller budget");
        assert.ok(peak >= 512 * 1024 * 1024, "admit the heap containing maps and frames");
        assert.equal(reserved, 0);
      });
    }
  });
}

for (const stop of ["memory", "cpu", "cancel"]) {
  test(`bundled cubemap rotations honor ${stop} refusal and release memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop cubemap rotation: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.cases[1]!.args.slice(0, -1), "pipe:1"],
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
