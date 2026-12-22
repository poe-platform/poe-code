import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: hold both 10x1 charts and five patches fixed.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-colormap-patch-size.json.gz", import.meta.url))).toString()) as Record<string, {
  case: { args: string[]; inputHex: string; files: Record<string, string> };
  expectedHex: string;
}>;

for (const size of [8, 12]) {
  test(`bundled colormap honors patch width for ${size}x${size} float video`, async t => {
    const outputs: Buffer[] = [];
    for (const variant of ["baseline", "active"]) {
      const { case: fixture, expectedHex } = cases[`${size}/colormap/patch_size/${variant}`]!;
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const files = { "/in": fixture.inputHex, ...fixture.files };
      for (const [path, hex] of Object.entries(files)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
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
      for (const [path, hex] of Object.entries(files)) {
        assert.equal(Buffer.from(await readFuseFile(fs, path)).toString("hex"), hex);
      }
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
      outputs.push(output);
    }
    assert.notDeepEqual(outputs[0], outputs[1]);
  });
}

test("colormap admits frame and scratch memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases["8/colormap/patch_size/active"]!.case;
  for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
    await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
  }
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("colormap memory refused");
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
  test(`colormap stops running work on ${cancel ? "cancellation" : "budget rejection"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases["8/colormap/patch_size/active"]!.case;
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController(), reason = new Error("stop colormap");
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
