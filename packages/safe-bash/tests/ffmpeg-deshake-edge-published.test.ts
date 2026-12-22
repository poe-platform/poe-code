import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-deshake-edge.json" with { type: "json" };

// Both edge modes were recorded twice with single-thread FFmpeg 7.0.2.
test("bundled deshake changes border pixels without changing motion estimates", async t => {
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  const outputs: Buffer[] = [];
  const reports: string[] = [];
  for (const edge of ["mirror", "blank"] as const) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    const args = fixture.args.map(arg => arg.replace("edge=mirror", `edge=${edge}`));
    let stderr = "";
    let reserved = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args, fs, cwd: "/", env: {},
      signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.deepEqual(output, inflateSync(Buffer.from(fixture.outputs[edge], "base64")), edge);
    const report = new TextDecoder().decode(await readFuseFile(fs, "/motion.csv"));
    // Wasm retains the sign of negated zero; the FFmpeg 7.0.2 recording does not.
    assert.equal(report.replaceAll("-0.000000", "0.000000"), fixture.motionCsv, edge);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(reserved, 0);
    outputs.push(output);
    reports.push(report);
  }
  assert.notDeepEqual(outputs[0], outputs[1]);
  assert.equal(reports[0], reports[1]);
});

test("deshake admits frame and CSV memory before allocating worker buffers", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  for (const path of ["/out", "/motion.csv"]) await writeFuseFile(fs, path, new TextEncoder().encode("KEEP"));
  const reason = new Error("deshake memory refused");
  let allocations = 0;
  t.mock.method(globalThis, "SharedArrayBuffer", new Proxy(SharedArrayBuffer, {
    construct(target, args) { allocations++; return Reflect.construct(target, args); }
  }));
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-y", ...fixture.args], fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() { assert.fail("output after memory rejection"); } },
    stderr: { async write() {} },
    memoryBudget: { reserve(bytes) { assert.ok(bytes >= 512 * 1024 * 1024); throw reason; } }
  })), error => error === reason);
  assert.equal(allocations, 0);
  for (const path of ["/out", "/motion.csv"]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), "KEEP");
  }
});

test("deshake counts the motion CSV against the file output budget", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  let reserved = 0;
  const result = await createFfmpegCommand({ limits: { maxFileBytes: input.length } }).execute({
    command: "ffmpeg", args: fixture.args, fs, cwd: "/", env: {},
    signal: AbortSignal.timeout(10000), stdin: (async function* () {})(),
    stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  });
  // The video alone fits exactly. Its sidecar must exhaust the shared allowance.
  assert.equal(result.exitCode, 1);
  assert.ok(stderr.includes("file write limit exceeded"), stderr);
  assert.equal(reserved, 0);
});
