import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 output: four 8 fps main frames and four 2 fps secondary frames.
const fixtures = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-xmedian-sync.json.gz", import.meta.url))).toString()) as {
  size: number; args: string[]; inputHex: string; files: Record<string, string>;
  nearestHex: string; defaultHex: string;
}[];

for (const fixture of fixtures) {
  for (const mode of ["default", "nearest"] as const) {
    test(`bundled xmedian selects ${mode} samples without repeatlast at ${fixture.size}x${fixture.size}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const inputs = { "/in": fixture.inputHex, ...fixture.files };
      for (const [path, hex] of Object.entries(inputs)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
      let stderr = "", reserved = 0, peak = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args.map(arg => arg.replace("ts_sync_mode=nearest", `ts_sync_mode=${mode}`)),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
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
      assert.deepEqual(output, Buffer.from(mode === "nearest" ? fixture.nearestHex : fixture.defaultHex, "hex"));
      assert.equal(output.length, fixture.size * fixture.size * 3 * 4);
      for (const [path, hex] of Object.entries(inputs)) {
        assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
      }
      assert.ok(checks > 1);
      assert.ok(peak > 0);
      assert.equal(reserved, 0);
    });
  }
}

for (const stop of ["memory", "cancel", "budget"]) {
  test(`bundled xmedian preserves ${stop} rejection and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = fixtures[0]!;
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController();
    const reason = new Error(`stop xmedian: ${stop}`);
    let reserved = 0, writes = 0, allocations = 0;
    if (stop === "memory") {
      t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
        construct(target, args) { allocations++; return Reflect.construct(target, args); }
      }));
    }
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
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
