import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { before, test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, preloadFfmpegWasm } from "./index.js";

before(() => preloadFfmpegWasm(new URL("../dist/runtime/", import.meta.url)));

const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/showpalette.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, [string, ...unknown[]]> };
  native: { hex: string };
}[];

for (const row of cases) {
  test(`FFmpeg matches native ${row.case.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let checks = 0;
    try {
      for (const [name, [hex]] of Object.entries(row.case.files)) {
        await writeFuseFile(fs, `/${name}`, Buffer.from(hex, "hex"));
      }
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: row.case.args, fs, cwd: "/", env: {},
        signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
        stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const expected = Buffer.from(row.native.hex, "hex");
      assert.equal(output.length, expected.length);
      assert.equal(output.findIndex((value, index) => value !== expected[index]), -1, "first differing native byte");
      for (const [name, [hex]] of Object.entries(row.case.files)) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${name}`)), Buffer.from(hex, "hex"));
      }
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

test("admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("palette memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: cases[0]!.case.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected output"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`stops palette processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!.case;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.files.in![0], "hex"));
    const controller = new AbortController();
    const reason = new Error(`stop palette: ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
      stdin: (async function* () {})(),
      stdout: { async write(bytes) {
        assert.ok(bytes.length > 0);
        assert.ok(reserved > 0);
        writes++;
        if (stop === "cancel") controller.abort(reason);
      } },
      stderr: { async write() {} },
      checkBudget() { if (stop === "budget" && writes > 0) throw reason; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }]) {
  test(`enforces ${Object.keys(limits)[0]} while rendering the palette`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!.case;
    await writeFuseFile(fs, "/in", Buffer.from(fixture.files.in![0], "hex"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("limit exceeded"), stderr);
  });
}

test("preserves all eight 32x32 frames at 4 fps", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[2]!.case;
  await writeFuseFile(fs, "/in", Buffer.from(fixture.files.in![0], "hex"));
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg", args: [...fixture.args.slice(0, -3), "-f", "framecrc", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  assert.ok(lines.includes("#dimensions 0: 32x32"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").slice(0, 5).map(Number)
  ), Array.from({ length: 8 }, (_, index) => [0, index, index, 1, 1024]));
});

// FFmpeg 7 RGB-to-gray samples at rounding boundaries, plus range endpoints.
for (const [format, input, expected] of [
  ["bgra", [85, 144, 108, 255, 0, 0, 0, 255, 255, 255, 255, 255], [127, 0, 255]],
  ["gray", [127, 0, 255], [127, 0, 255]]
] as const) {
  test(`preserves ${format}-to-gray rounding and endpoints without showpalette`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Uint8Array.from(input));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", "3x1",
        "-i", "/in", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), Uint8Array.from(expected));
  });
}
