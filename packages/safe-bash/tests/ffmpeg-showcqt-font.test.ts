import assert from "node:assert/strict";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-showcqt-font.json" with { type: "json" };
import dejavuSans from "@poe-code/document-fonts/latin/DejaVuSans";
import { decodeFont } from "@poe-code/document-fonts/decode";

const font = decodeFont(dejavuSans);
const input = gunzipSync(Buffer.from(fixture.input, "base64"));

// Recorded FFmpeg 7.0.2 RGB24 output; no native processes or host font lookup.
test("bundled showcqt selects identical local glyphs by fontfile and family", async t => {
  const outputs: Buffer[] = [];
  for (const sample of fixture.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/local.ttf", font);
    await mkdirFusePath(fs, "/fonts");
    await writeFuseFile(fs, "/fonts/supplied.ttf", font);
    await writeFuseFile(fs, "/fonts.conf", new TextEncoder().encode(
      "<fontconfig><dir>/fonts</dir><cachedir>/cache</cachedir></fontconfig>"));
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: sample.args, fs, cwd: "/", env: { FONTCONFIG_FILE: "/fonts.conf" },
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.doesNotMatch(stderr, /cannot find a valid font|Could not load font/);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = gunzipSync(Buffer.from(sample.native, "base64"));
    assert.equal(output.length, 384 * 96 * 3);
    assert.equal(Buffer.compare(output, expected), 0, `${sample.name}: recorded RGB24 bytes`);
    assert.ok(checks > 1, "execution checks the caller budget");
    assert.equal(reserved, 0, "execution releases its working memory");
    assert.deepEqual(await readFuseFile(fs, "/local.ttf"), font);
    outputs.push(output);
  }
  const [builtin, file, family] = outputs as [Buffer, Buffer, Buffer];
  const axisStart = 384 * 40 * 3;
  const axisEnd = 384 * 56 * 3;
  assert.deepEqual(file, family, "file and family select the same supplied glyphs");
  assert.notDeepEqual(file.subarray(axisStart, axisEnd), builtin.subarray(axisStart, axisEnd));
  assert.deepEqual(file.subarray(0, axisStart), builtin.subarray(0, axisStart));
  assert.deepEqual(file.subarray(axisEnd), builtin.subarray(axisEnd));
});

for (const stop of ["cancel", "budget"] as const) {
  test(`showcqt stops active processing on ${stop} and releases working memory`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/local.ttf", font);
    const args = [...fixture.cases[1]!.args];
    args.splice(args.indexOf("-frames:v"), 2);
    args[args.length - 1] = "pipe:1";
    args.unshift("-stream_loop", "-1");
    const controller = new AbortController();
    const reason = new Error(`showcqt ${stop}`);
    let reserved = 0;
    let writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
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

test("showcqt admits working memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", input);
  await writeFuseFile(fs, "/local.ttf", font);
  const reason = new Error("showcqt memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: fixture.cases[1]!.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
});
