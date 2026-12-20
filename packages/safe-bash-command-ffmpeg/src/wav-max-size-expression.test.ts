import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import fixture from "./fixtures/wav-max-size-expression.json" with { type: "json" };
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

for (const expression of ["2*256", "512", "(128+128)*2", "2048/4", "1024-512", "2^9", " +512 ", "0.5Ki"]) {
  it(`WAV max_size ${expression} matches the recorded first packet`, async () => {
    const fs = Volume.fromJSON({});
    fs.writeFileSync("/in", Buffer.from(fixture.inputHex, "hex"));
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits: {
      maxMemoryBytes: 8388608, maxInputBytes: 2092, maxOutputBytes: 8192, maxCpuMs: 1000
    } }), {
      args: ["-v", "error", "-f", "wav", "-max_size", expression, "-i", "/in",
        "-c:a", "copy", "-frames:a", "1", "-f", "wav", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(),
      stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, fs);
    assert.equal(result.exitCode, 0, stderr);
    const output = fs.readFileSync("/out") as Buffer;
    const reference = Buffer.from(fixture.outputHex, "hex");
    // Container encoder metadata can differ; the recorded PCM packet must match.
    const data = output.indexOf("data") + 4;
    const expected = reference.indexOf("data") + 4;
    assert.equal(output.readUInt32LE(data), 512);
    assert.deepEqual(output.subarray(data + 4), reference.subarray(expected + 4));
  });
}

it("sync WAV copy evaluates max_size arithmetic", () => {
  let output: Uint8Array | undefined;
  const result = evalSyncFfmpeg(["-f", "wav", "-max_size", "2*256", "-i", "/in", "-c:a", "copy", "-f", "s16le", "/out"], undefined,
    path => path === "/in" ? Buffer.from(fixture.inputHex, "hex") : undefined,
    (_path, bytes) => { output = bytes; return true; });
  assert.equal(result, "");
  assert.deepEqual(Buffer.from(output!), Buffer.from(fixture.inputHex, "hex").subarray(44, 44 + 1024));
});

for (const [name, expression] of [
  ["negative", "1-2"], ["fractional", "3/2"], ["overflow", "2147483647+1"],
  ["division by zero", "1/0"], ["invalid text", "invalid"], ["trailing text", "512garbage"],
  ["incomplete", "2*"], ["empty", ""], ["whitespace", "   "],
  ["length", "0".repeat(4097)], ["operations", "0+".repeat(1024) + "512"],
  ["depth", "(".repeat(66) + "512" + ")".repeat(66)]
]) {
  it(`rejects ${name} max_size before reading or writing`, async () => {
    const args = ["-max_size", expression!, "-i", "/in", "-c:a", "copy", "/out"];
    let reads = 0, writes = 0;
    assert.equal(evalSyncFfmpeg(args, undefined,
      () => { reads++; return Buffer.from(fixture.inputHex, "hex"); },
      () => { writes++; return true; }), undefined);
    assert.equal(reads, 0);
    assert.equal(writes, 0);
    let stderr = "";
    const fs = Volume.fromJSON({});
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, fs);
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("-max_size"), stderr);
    assert.equal(fs.existsSync("/out"), false);
  });
}

for (const failure of ["cancel", "cpu", "memory"]) {
  it(`preserves ${failure} rejection while parsing max_size`, async () => {
    const reason = new Error(`${failure} exhausted`);
    const abort = new AbortController();
    if (failure === "cancel") abort.abort(reason);
    let reserved = false;
    const fs = Volume.fromJSON({ "/in": Buffer.from(fixture.inputHex, "hex"), "/out": "KEEP" });
    await assert.rejects(executeWithVolume(createFfmpegCommand(), {
      args: ["-y", "-f", "wav", "-max_size", "2*256", "-i", "/in", "-c:a", "copy", "-f", "wav", "/out"],
      command: "ffmpeg", cwd: "/", env: {}, signal: abort.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve() {
        if (failure === "memory") throw reason;
        reserved = true;
        return () => {};
      } },
      checkBudget() { if (failure === "cpu" && reserved) throw reason; }
    }, fs), error => error === reason);
    assert.equal(fs.readFileSync("/out").toString(), "KEEP");
  });
}
