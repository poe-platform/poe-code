import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-tiltandshift.json" with { type: "json" };

// Inputs and complete outputs recorded with FFmpeg 7.0.2, compressed as zlib/base64.
for (const fixture of cases) {
  test(`bundled tiltandshift matches native bytes and EOF frame count: ${fixture.name}`, async () => {
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    for (const filter of [fixture.args[fixture.args.indexOf("-vf") + 1]!, "null"]) {
      const fs = createMemoryFuseFileSystem();
      let reserved = 0;
      let checks = 0;
      try {
        await writeFuseFile(fs, "/in", input);
        const args = [...fixture.args];
        args[args.indexOf("-vf") + 1] = filter;
        let stderr = "";
        const result = await createFfmpegCommand().execute({
          command: "ffmpeg", args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          checkBudget() { checks++; },
          memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
        });
        assert.equal(result.exitCode, 0, stderr);
        const expected = filter === "null" ? input : inflateSync(Buffer.from(fixture.output, "base64"));
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
        assert.ok(checks > 1);
        assert.equal(reserved, 0);
      } finally { await fs.destroy(); }
    }
  });
}

test("bundled tiltandshift admits memory before allocating the runtime", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!;
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("tiltandshift memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled tiltandshift stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[3]!;
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop tiltandshift: ${stop}`);
    let reserved = 0;
    let writes = 0;
    let checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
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
      checkBudget() { checks++; if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
