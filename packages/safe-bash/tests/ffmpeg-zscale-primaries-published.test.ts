import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-zscale-primaries.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: two linear GBRP frames at both 16x12 and 24x16.
// Each input/output primary option is varied alone, including long aliases.
// Equal primaries preserve all samples; BT.709 and BT.2020 convert both ways.
for (const fixture of fixtures) {
  test(`bundled zscale converts linear GBRP primaries through EOF: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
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
    assert.equal(output.length, input.length);
    assert.deepEqual(output, inflateSync(Buffer.from(fixture.output, "base64")));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak >= 512 * 1024 * 1024, "admit the bounded heap for conversion scratch and frames");
    assert.ok(checks > 1, "consult the caller budget throughout processing");
    assert.equal(reserved, 0);
  });
}

for (const fixture of fixtures.filter(entry => entry.name === "gbrp/16/active/p" || entry.name === "gbrp/16/active/pin")) {
  test(`bundled zscale admits primaries memory before allocation: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
    const reason = new Error("primaries memory refused");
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
    test(`bundled zscale stops primaries processing on ${stop}: ${fixture.name}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
      const controller = new AbortController();
      const reason = new Error(`stop primaries: ${stop}`);
      let reserved = 0, writes = 0, checks = 0;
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
}
