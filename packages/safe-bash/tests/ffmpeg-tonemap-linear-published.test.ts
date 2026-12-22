import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings include float RGB inputs above one, up to four.
const cases: Record<string, {
  case: { args: string[]; inputHex: string; settings: { param: number; peak: number } };
  expectedHex: string;
}> = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-tonemap-linear.json.gz", import.meta.url))).toString());

for (const size of [8, 12]) {
  test(`bundled linear tonemap scales ${size}x${size} float video by param / peak`, async t => {
    const outputs: Buffer[] = [];
    for (const variant of ["param/baseline", "param/active", "peak/active"]) {
      const { case: fixture, expectedHex } = cases[`${size}/tonemap/${variant}`]!;
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const input = Buffer.from(fixture.inputHex, "hex");
      await writeFuseFile(fs, "/in", input);
      let stderr = "", reserved = 0, checks = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"), variant);
      assert.equal(output.length, input.length);
      for (let offset = 0; offset < input.length; offset += 4) {
        assert.equal(output.readFloatLE(offset), Math.fround(input.readFloatLE(offset) * fixture.settings.param / fixture.settings.peak));
      }
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.notDeepEqual(outputs[0], outputs[1]);
    assert.deepEqual(outputs[1], outputs[2], "halving param and doubling peak produce the same scaling");
  });
}

test("tonemap admits frame and scratch memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases["8/tonemap/param/active"]!.case;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("tonemap memory refused");
  let allocations = 0, reservations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { reservations++; assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(reservations, 1);
  assert.equal(allocations, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "KEEP");
});

for (const cancel of [false, true]) {
  test(`tonemap stops running work on ${cancel ? "cancellation" : "budget rejection"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases["8/tonemap/param/active"]!.case;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    const controller = new AbortController(), reason = new Error("stop tonemap");
    let reserved = 0, emitted = false, checks = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"], fs, cwd: "/", env: {},
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write() { emitted = true; if (cancel) controller.abort(reason); } },
      stderr: { async write() {} },
      checkBudget() { checks++; if (emitted && !cancel) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.ok(emitted);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}
