import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-aresample-matrix.json" with { type: "json" };

test("bundled aresample preserves Dolby Pro Logic II signed surround contributions", async t => {
  const input = Buffer.from(reference.inputHex, "hex");
  const outputs: Buffer[] = [];
  for (const fixture of reference.cases) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let reserved = 0, peak = 0, checks = 0, stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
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
    assert.equal(output.length, input.length / 6 * 2, "downmixes 5.1 to stereo without changing duration");
    assert.deepEqual(output, Buffer.from(fixture.outputHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1, "checks the execution budget during processing");
    assert.ok(peak > 0, "accounts for runtime memory");
    assert.equal(reserved, 0, "releases runtime memory");
    outputs.push(output);
  }
  assert.notDeepEqual(outputs[0], outputs[1], "matrix encoding changes the ordinary stereo mix");
});

for (const stop of ["cancel", "budget"]) {
  test(`bundled Dolby Pro Logic II stops active processing on ${stop}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(reference.inputHex, "hex"));
    const args = ["-stream_loop", "-1", ...reference.cases[1]!.args.slice(0, -1), "pipe:1"];
    const controller = new AbortController(), reason = new Error(`stop matrix encoding: ${stop}`);
    let reserved = 0, writes = 0;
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
    assert.ok(writes > 0);
    assert.equal(reserved, 0);
  });
}
