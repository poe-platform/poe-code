import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-spp-idct.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: two 32x32 YUV420P frames at 4 fps, quality=3, qp=12.
test("bundled spp selects its inverse transform independently of quality and qp", async t => {
  const outputs = new Map<string, Buffer>();
  for (const recorded of fixture.cases) for (const name of recorded.names) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = inflateSync(Buffer.from(fixture.input, "base64"));
    const expected = inflateSync(Buffer.from(recorded.expected, "base64"));
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: fixture.args.map(arg => arg.startsWith("spp=") ? `spp=quality=3:qp=12:idct=${name}` : arg),
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 2 * 32 * 32 * 3 / 2);
    assert.equal(Buffer.compare(output, expected), 0, `every native byte for idct=${name}`);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "checks execution budget during processing");
    assert.ok(peak > input.length && peak <= 514 * 1024 * 1024, "bounds runtime and transfer buffers");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.set(name, output);
  }
  assert.equal(outputs.get("auto")!.filter((byte, index) => byte !== outputs.get("int")![index]).length, 71,
    "changing only idct alters 71 bytes across the two frames");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled spp idct=int stops active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.input, "base64")));
    const controller = new AbortController();
    const reason = new Error(`stop spp inverse transform: ${stop}`);
    let reserved = 0, writes = 0;
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-stream_loop", "-1", ...fixture.args.slice(0, -1).map(arg =>
        arg.startsWith("spp=") ? "spp=quality=3:qp=12:idct=int" : arg), "pipe:1"],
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
