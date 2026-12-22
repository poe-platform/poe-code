import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { before, test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

// FFmpeg 7.0.2 recordings use the same RGB24 image and independent gray16le maps.
const cases: Record<string, {
  case: { args: string[]; inputHex: string; files: Record<string, string> };
  expectedHex: string;
}> = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/remap-format.json.gz", import.meta.url))).toString());

for (const size of [8, 12]) {
  for (const [variant, format, bytesPerPixel] of [["baseline", "color", 3], ["active", "gray", 2]] as const) {
    test(`remap negotiates ${format} from ${size}x${size} RGB24 without an output pixel format`, async t => {
      const { case: fixture, expectedHex } = cases[`${size}/remap/format/${variant}`]!;
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const inputs = { "/in": fixture.inputHex, ...fixture.files };
      for (const [path, hex] of Object.entries(inputs)) await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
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
      assert.equal(output.length, size * size * bytesPerPixel);
      assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
      const input = Buffer.from(fixture.inputHex, "hex");
      for (let row = 0; row < size; row++) {
        const offset = row * size * bytesPerPixel;
        if (format === "gray") assert.equal(output.readUInt16LE(offset), 4096, "out-of-range black uses limited-range gray16");
        else {
          assert.deepEqual(output.subarray(offset, offset + 3), Buffer.alloc(3));
          for (let column = 1; column < size; column++) {
            const source = (row * size + size - column) * 3;
            assert.deepEqual(output.subarray(offset + column * 3, offset + column * 3 + 3), input.subarray(source, source + 3));
          }
        }
      }
      for (const [path, hex] of Object.entries(inputs)) assert.deepEqual(Buffer.from(await readFuseFile(fs, path)), Buffer.from(hex, "hex"));
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    });
  }
}

test("remap admits frame and scratch memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases["8/remap/format/active"]!.case;
  for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
    await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
  }
  await writeFuseFile(fs, "/out", new TextEncoder().encode("KEEP"));
  const reason = new Error("remap memory refused");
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
  test(`remap stops running work on ${cancel ? "cancellation" : "budget rejection"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases["8/remap/format/active"]!.case;
    for (const [path, hex] of Object.entries({ "/in": fixture.inputHex, ...fixture.files })) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController(), reason = new Error("stop remap");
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
