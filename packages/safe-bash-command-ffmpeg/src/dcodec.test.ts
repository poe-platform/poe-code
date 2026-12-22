import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegLimits } from "./index.js";

// Recorded with native FFmpeg 7.0.2: QuickTime timecode is copied as four bytes.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dcodec.json", import.meta.url), "utf8")) as {
  inputHex: string; args: string[]; outputHex: string;
};

async function run(args: string[], limits: Partial<FfmpegLimits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits: {
      maxCpuMs: 2000, maxMemoryBytes: 16777216, maxOutputBytes: 262144, ...limits
    } }).execute({
      args, command: "ffmpeg", cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

for (const option of ["-dcodec", "-c"]) {
  it(`copies the selected QuickTime data stream with ${option}`, async () => {
    const result = await run(fixture.args.map(arg => arg === "-dcodec" ? option : arg));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.output.toString("hex"), fixture.outputHex);
  });
}

for (const limits of [{ maxOutputBytes: 3 }, { maxMemoryBytes: 1 }]) {
  it(`retains resource limits with -dcodec copy (${Object.keys(limits)[0]})`, async () => {
    const result = await run(fixture.args, limits);
    assert.equal(result.exitCode, 1, result.stderr);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("does not silently copy an unsupported data encoder", async () => {
  const result = await run(fixture.args.map(arg => arg === "copy" ? "invalid_encoder" : arg));
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("invalid_encoder"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

it("preserves cancellation with -dcodec copy", async () => {
  await assert.rejects(run(fixture.args, {}, AbortSignal.abort()), { name: "AbortError" });
});

it("reports a missing data codec argument without writing output", async () => {
  const result = await run(["-i", "/in", "-dcodec"]);
  assert.equal(result.exitCode, 1, result.stderr);
  assert.ok(result.stderr.includes("Missing argument"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

it("copies QuickTime data through the synchronous evaluator", () => {
  let output: Uint8Array | undefined;
  const result = evalSyncFfmpeg(["-y", "-i", "/in", "-c", "copy", "-dcodec", "copy", "/out.mov"], undefined,
    () => Buffer.from(fixture.inputHex, "hex"),
    (_path, bytes) => { output = bytes; return true; });
  assert.equal(result, "");
  assert.ok(output);
  const document = parseMp4(output);
  assert.equal(document.tracks.length, 2);
  const data = document.tracks.find(track => track.type === "data");
  assert.ok(data);
  assert.equal(Buffer.from(data.samples[0]!.data).toString("hex"), fixture.outputHex);
});
