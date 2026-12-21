import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three primary frames and one secondary frame at 4 fps.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-lut2-repeat.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; files: Record<string, string>; expectedHex: string;
}[];

for (const fixture of cases) {
  test(`bundled lut2 repeats the final secondary frame: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, Buffer.from(hex, "hex"));
    }
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(fixture.expectedHex, "hex"));
    for (const [path, hex] of Object.entries(fixture.files)) {
      assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${path}`)), Buffer.from(hex, "hex"));
    }
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

test("bundled lut2 admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("lut2 memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled lut2 stops repeating on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!;
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController(), reason = new Error(`stop lut2: ${stop}`);
    let reserved = 0, writes = 0;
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
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
