import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: four or five black/red/green/blue/white patches,
// absolute and relative Euclidean targets, and unclipped planar float output.
const cases = [
  "./fixtures/ffmpeg-colormap-target.json.gz",
  "../../safe-bash-command-ffmpeg/src/fixtures/colormap-patches.json.gz"
].flatMap(file => JSON.parse(gunzipSync(readFileSync(new URL(file, import.meta.url))).toString())) as {
  case: { name: string; args: string[]; files: Record<string, string>; limits: { maxOutputBytes: number; maxCpuMs: number } };
  expectedHex: string;
}[];

for (const { case: fixture, expectedHex } of cases) {
  test(`bundled ${fixture.name} preserves recorded float samples`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    let stderr = "", reserved = 0, checks = 0;
    const result = await createFfmpegCommand({ limits: { maxOutputBytes: fixture.limits.maxOutputBytes, timeoutMs: fixture.limits.maxCpuMs } }).execute({
      command: "ffmpeg", args: fixture.args,
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = Buffer.from(expectedHex, "hex");
    assert.equal(output.length, expected.length);
    assert.ok(output.equals(expected), "recorded float samples differ");
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
  });
}

for (const cancel of [false, true]) {
  test(`bundled colormap ${cancel ? "honors cancellation" : "enforces output limits"}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const fixture = cases[0]!.case;
    for (const [path, hex] of Object.entries(fixture.files)) {
      await writeFuseFile(fs, path, Buffer.from(hex, "hex"));
    }
    const controller = new AbortController();
    const reason = new Error("stop colormap");
    let reserved = 0, stderr = "";
    const result = Promise.resolve(createFfmpegCommand({ limits: { maxOutputBytes: cancel ? 131072 : 1 } }).execute({
      command: "ffmpeg", args: [...fixture.args.slice(0, -1), "pipe:1"],
      fs, cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(),
      stdout: { async write() { if (cancel) controller.abort(reason); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    }));
    if (cancel) await assert.rejects(result, error => error === reason);
    else {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes("output limit exceeded"), stderr);
    }
    assert.equal(reserved, 0);
  });
}
