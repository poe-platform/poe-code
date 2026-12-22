import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { parseMp4 } from "@poe-code/mp4-ast";
import { createFfmpegCommand, evalSyncFfmpeg, type FfmpegLimits } from "./index.js";

// Native FFmpeg 7.0.2: the recorded QuickTime timecode packet is 00016b97.
const fixture = JSON.parse(readFileSync(new URL("./fixtures/dcodec.json", import.meta.url), "utf8")) as {
  inputHex: string; outputHex: string;
};
const input = Buffer.from(fixture.inputHex, "hex");

async function copy(options: string[], limits?: Partial<FfmpegLimits>, signal = new AbortController().signal,
  maps = ["0:d:0"], format = "data") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    await writeFuseFile(fs, "/out", Buffer.from("KEEP"));
    let stderr = "";
    const result = await createFfmpegCommand({ limits }).execute({
      args: ["-v", "error", "-y", "-i", "/in", ...maps.flatMap(map => ["-map", map]), ...options, "-f", format, "/out"],
      command: "ffmpeg", cwd: "/", env: {}, fs, signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    return { ...result, stderr, output: Buffer.from(await readFuseFile(fs, "/out")) };
  } finally {
    await fs.destroy();
  }
}

for (const option of ["-c", "-c:d", "-codec:d", "-c:d:0", "-codec:d:0"]) {
  it(`copies the recorded timecode bytes with ${option}`, async () => {
    const result = await copy([option, "copy"]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.outputHex);
  });

  it(`accepts ${option} in synchronous MOV output without changing video packets`, () => {
    let output: Uint8Array | undefined;
    const result = evalSyncFfmpeg(["-y", "-i", "/in", "-c", "copy", option, "copy", "/out.mov"], undefined,
      () => input, (_path, bytes) => { output = bytes; return true; });
    assert.equal(result, "");
    assert.ok(output);
    assert.deepEqual(parseMp4(output).tracks.map(track => track.samples.map(sample => Buffer.from(sample.data).toString("hex"))),
      parseMp4(input).tracks.map(track => track.samples.map(sample => Buffer.from(sample.data).toString("hex"))));
  });
}

it("uses output data ordinals and the last matching codec, ignoring unmatched encoders", async () => {
  for (const options of [
    ["-c:d:1", "invalid_encoder", "-c:d:0", "copy"],
    ["-c:d", "invalid_encoder", "-c:d:0", "copy"],
    ["-c:d:0", "invalid_encoder", "-codec:d", "copy"],
    ["-c:d:0", "invalid_encoder", "-c", "copy"]
  ]) {
    const result = await copy(options);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.toString("hex"), fixture.outputHex);
  }
});

it("keeps video and data packets unchanged with a data-only codec selector", async () => {
  const result = await copy(["-c:v", "copy", "-c:d:0", "copy"], undefined, undefined, ["0:v", "0:d"], "mov");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(parseMp4(result.output).tracks.map(track => track.samples.map(sample => Buffer.from(sample.data).toString("hex"))),
    parseMp4(input).tracks.map(track => track.samples.map(sample => Buffer.from(sample.data).toString("hex"))));
});

it("resolves synchronous data selectors before validating selected encoders", () => {
  for (const options of [
    ["-c:d:1", "invalid_encoder", "-c:d:0", "copy"],
    ["-c:d", "invalid_encoder", "-c:d:0", "copy"],
    ["-c:d:0", "invalid_encoder", "-codec:d", "copy"],
    ["-c:d:0", "invalid_encoder", "-c", "copy"]
  ]) {
    let output: Uint8Array | undefined;
    const result = evalSyncFfmpeg(["-y", "-i", "/in", "-c", "copy", ...options, "/out.mov"], undefined,
      () => input, (_path, bytes) => { output = bytes; return true; });
    assert.equal(result, "");
    assert.ok(output);
    const data = parseMp4(output).tracks.find(track => track.type === "data");
    assert.ok(data);
    assert.equal(Buffer.from(data.samples[0]!.data).toString("hex"), fixture.outputHex);
  }
});

it("declines an unsupported synchronous data encoder without writing output", () => {
  const result = evalSyncFfmpeg(["-y", "-i", "/in", "-c", "copy", "-codec:d:0", "invalid_encoder", "/out.mov"],
    undefined, () => input, () => assert.fail("must not write output"));
  assert.equal(result, undefined);
});

it("validates each mapped data stream's selected encoder before replacing output", async () => {
  const result = await copy(["-c:d:0", "copy", "-codec:d:1", "invalid_encoder"], undefined, undefined,
    ["0:d:0", "0:d:0"], "mov");
  assert.notEqual(result.exitCode, 0);
  assert.ok(result.stderr.includes("invalid_encoder"), result.stderr);
  assert.equal(result.output.toString(), "KEEP");
});

for (const option of ["-c:d:", "-c:d:-1", "-c:d:1.5", "-codec:d:foo", "-c:d:9007199254740992"]) {
  it(`rejects malformed data selector ${option} without replacing output`, async () => {
    const result = await copy([option, "copy"]);
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.output.toString(), "KEEP");
  });
}

for (const limits of [{ maxOutputBytes: 3 }, { maxMemoryBytes: input.length - 1 }]) {
  it(`retains ${Object.keys(limits)[0]} with an indexed data codec`, async () => {
    const result = await copy(["-codec:d:0", "copy"], limits);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("retains cancellation with an indexed data codec", async () => {
  await assert.rejects(copy(["-c:d:0", "copy"], undefined, AbortSignal.abort()), { name: "AbortError" });
});

it("retains CPU limits with an indexed data codec", async () => {
  await assert.rejects(copy(["-c:d:0", "copy"], { maxCpuMs: -1 }), { limitName: "maxCpuMs" });
});
