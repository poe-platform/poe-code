import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume, observeFiles } from "./test-filesystem.test.js";
import cases from "./subtitle-decoder-cases.json" with { type: "json" };

const sentinel = "existing output";
async function run(args: string[], sync = false) {
  const volume = Volume.fromJSON(Object.fromEntries([
    ...cases.map(({ decoder, inputHex }) => [`/${decoder}`, Buffer.from(inputHex, "hex")]),
    ["/out", sentinel]
  ]));
  let stderr = "";
  const reads: string[] = [];
  const writes: string[] = [];
  const result = sync ? evalSyncFfmpeg(args, undefined,
    path => { reads.push(path); return volume.readFileSync(path) as Buffer; },
    (path, bytes) => { writes.push(path); volume.writeFileSync(path, bytes); return true; })
    : await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume, memory => observeFiles(memory, {
      read(path, bytes) { reads.push(path); return bytes; },
      create(path) { writes.push(path); }, write(path) { writes.push(path); }
    }));
  return { result, stderr, reads, writes, output: volume.readFileSync("/out", "utf8") };
}

// Compact recorded FFmpeg 5.1.4 WASM inputs/outputs; no reference process at test time.
for (const sync of [false, true]) {
  for (const { decoder, format, srt } of cases) {
    it(`keeps ${decoder} input decoding independent of the SRT default encoder (sync=${sync})`, async () => {
      for (const selection of [[], ["-c:s", decoder]]) {
        const outcome = await run(["-v", "error", "-y", "-f", format, ...selection,
          "-i", `/${decoder}`, "-f", "srt", "/out"], sync);
        assert.deepEqual(outcome.result, sync ? "" : { exitCode: 0 }, outcome.stderr);
        assert.equal(outcome.output, srt);
      }
    });
  }

  for (const decoder of ["not_a_decoder", "copy", "pcm_s16le"]) {
    it(`rejects input subtitle decoder ${decoder} before I/O despite a valid output encoder (sync=${sync})`, async () => {
      const outcome = await run(["-y", "-c:s", decoder, "-i", "/subrip",
        "-c:s", "subrip", "-f", "srt", "/out"], sync);
      assert.deepEqual(outcome.result, sync ? undefined : { exitCode: 1 }, outcome.stderr);
      if (!sync) assert.ok(outcome.stderr.includes(`Unknown decoder '${decoder}'`), outcome.stderr);
      assert.deepEqual(outcome.reads, []);
      assert.deepEqual(outcome.writes, []);
      assert.equal(outcome.output, sentinel);
    });
  }

  it(`does not silently ignore a supported but mismatching subtitle decoder (sync=${sync})`, async () => {
    const outcome = await run(["-y", "-c:s", "mov_text", "-i", "/subrip",
      "-c:s", "subrip", "-f", "srt", "/out"], sync);
    assert.deepEqual(outcome.result, sync ? undefined : { exitCode: 1 }, outcome.stderr);
    if (!sync) assert.ok(outcome.stderr.includes("Subtitle decoder 'mov_text' is not supported for subrip"), outcome.stderr);
    assert.deepEqual(outcome.writes, []);
    assert.equal(outcome.output, sentinel);
  });

  it(`resets the subtitle decoder between inputs (sync=${sync})`, async () => {
    const outcome = await run(["-y", "-c:s", "ass", "-i", "/ass",
      "-i", "/subrip", "-f", "srt", "/out"], sync);
    assert.deepEqual(outcome.result, sync ? "" : { exitCode: 0 }, outcome.stderr);
    assert.equal(outcome.output, cases.find(c => c.decoder === "ass")!.srt);
  });

  it(`lets the last bare decoder replace a subtitle-specific input choice (sync=${sync})`, async () => {
    const outcome = await run(["-y", "-c:s", "not_a_decoder", "-c", "subrip",
      "-i", "/subrip", "-f", "srt", "/out"], sync);
    assert.deepEqual(outcome.result, sync ? "" : { exitCode: 0 }, outcome.stderr);
  });
}

for (const option of ["-scodec", "-codec:s"]) {
  it(`scopes the ${option} alias to its input`, async () => {
    const outcome = await run(["-y", option, "ass", "-i", "/ass", option, "subrip", "-f", "srt", "/out"]);
    assert.deepEqual(outcome.result, { exitCode: 0 }, outcome.stderr);
    assert.equal(outcome.output, cases.find(c => c.decoder === "ass")!.srt);
    const invalid = await run(["-y", option, "not_a_decoder", "-i", "/ass", option, "subrip", "-f", "srt", "/out"]);
    assert.deepEqual(invalid.result, { exitCode: 1 });
    assert.ok(invalid.stderr.includes("Unknown decoder 'not_a_decoder'"), invalid.stderr);
    assert.deepEqual(invalid.reads, []);
  });
}

it("preserves output-only subtitle encoder selection", async () => {
  const outcome = await run(["-y", "-i", "/subrip", "-c:s", "ass", "-f", "srt", "/out"]);
  assert.deepEqual(outcome.result, { exitCode: 1 });
  assert.ok(outcome.stderr.includes("Subtitle encoder 'ass' is not supported for srt"), outcome.stderr);
  assert.equal(outcome.output, sentinel);
});
