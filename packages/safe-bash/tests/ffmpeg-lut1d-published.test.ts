import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/ffmpeg-lut1d.json.gz", import.meta.url))).toString()) as {
  case: { name: string; args: string[]; files: Record<string, string[]> };
  native: { hex: string };
}[];

for (const { case: fixture, native } of cases) {
  test(`bundled lut1d matches FFmpeg 7.0.2: ${fixture.name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [name, values] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${name}`, Buffer.from(values[0]!, "hex"));
    }
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), Buffer.from(native.hex, "hex"));
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

// Exercise the published worker's resource boundaries with the same LUT command.
test("bundled lut1d admits memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const fixture = cases[0]!.case;
  for (const [name, values] of Object.entries(fixture.files)) {
    await writeFuseFile(fs, `/${name}`, Buffer.from(values[0]!, "hex"));
  }
  const reason = new Error("lut1d memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(), stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled lut1d stops active processing on ${stop} and releases memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!.case;
    for (const [name, values] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${name}`, Buffer.from(values[0]!, "hex"));
    }
    const controller = new AbortController();
    const reason = new Error(`stop lut1d: ${stop}`);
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
  test(`bundled lut1d enforces ${Object.keys(limits)[0]}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!.case;
    for (const [name, values] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, `/${name}`, Buffer.from(values[0]!, "hex"));
    }
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.notEqual(result.exitCode, 0);
    assert.match(stderr, /limit exceeded/);
  });
}
