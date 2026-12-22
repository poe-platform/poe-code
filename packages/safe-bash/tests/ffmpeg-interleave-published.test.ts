import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixtures from "./fixtures/ffmpeg-interleave.json" with { type: "json" };
import longestFixtures from "./fixtures/ffmpeg-interleave-longest.json" with { type: "json" };
import shortestFixtures from "./fixtures/ffmpeg-interleave-shortest.json" with { type: "json" };
import firstFixtures from "./fixtures/ffmpeg-interleave-first.json" with { type: "json" };
import threeInputFixtures from "./fixtures/ffmpeg-interleave-n.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs use equal timestamps on both inputs.
// Reversing the pads must also reverse each pair of output frames.
const first = fixtures[0]!;
const recorded = inflateSync(Buffer.from(first.expected, "base64"));
const reversed = Buffer.concat(Array.from({ length: recorded.length / 256 }, (_, index) => {
  const source = index ^ 1;
  return recorded.subarray(source * 256, (source + 1) * 256);
}));
// Unequal lengths and rates: longest drains all inputs; shortest stops at the first EOF.
// First stops when input zero ends. All break timestamp ties by input pad order.
// Three YUV444P inputs retain every plane and emit pads 0, 1, 2 at each timestamp.
const cases = [...fixtures, ...longestFixtures, ...shortestFixtures, ...firstFixtures, ...threeInputFixtures, {
  ...first, name: "interleave/reversed-input-pads",
  args: first.args.map(arg => arg === "[0:v][1:v]interleave=nb_inputs=2[v]" ? "[1:v][0:v]interleave=nb_inputs=2[v]" : arg),
  expected: deflateSync(reversed).toString("base64")
}];

for (const fixture of cases) {
  test(`bundled FFmpeg preserves pixels and frame order for ${fixture.name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let checks = 0;
    try {
      for (const [path, input] of Object.entries(fixture.files)) {
        await writeFuseFile(fs, `/${path}`, inflateSync(Buffer.from(input, "base64")));
      }
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: fixture.args,
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), inflateSync(Buffer.from(fixture.expected, "base64")));
      for (const [path, input] of Object.entries(fixture.files)) {
        assert.deepEqual(Buffer.from(await readFuseFile(fs, `/${path}`)), inflateSync(Buffer.from(input, "base64")));
      }
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}

for (const limits of [{ maxInputBytes: 100 }, { maxFileBytes: 100 }, { maxOutputBytes: 100 }, { maxOperations: 1 }]) {
  test(`bundled interleave enforces ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = firstFixtures[2]!;
    for (const [path, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, inflateSync(Buffer.from(input, "base64")));
    }
    let stderr = "";
    let reserved = 0;
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: limits.maxOutputBytes === undefined ? fixture.args : [...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 1);
    assert.match(stderr, /limit exceeded/);
    assert.equal(reserved, 0);
  });
}

test("bundled interleave reserves memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const reason = new Error("interleave memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixtures[0]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled interleave stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = firstFixtures[2]!;
    for (const [path, input] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${path}`, inflateSync(Buffer.from(input, "base64")));
    }
    const controller = new AbortController();
    const reason = new Error(`stop interleave: ${stop}`);
    let reserved = 0;
    let writes = 0;
    const args = fixture.args.slice(0, -1).flatMap(arg => arg === "-i" ? ["-stream_loop", "-1", arg] : [arg]);
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: [...args, "pipe:1"], fs, cwd: "/", env: {},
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
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    })), error => error === reason);
    assert.equal(writes, 1);
    assert.equal(reserved, 0);
  });
}
