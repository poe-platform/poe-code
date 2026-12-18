import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createFfmpegCommand, evalSyncFfmpeg } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

const input = Buffer.from(encodeWav({ sampleRate: 8000, channels: [Float64Array.of(0, 0.25, -0.25, 0)] }));

async function copy(before: string[], after: string[], sync: boolean) {
  const volume = Volume.fromJSON({ "/in.wav": input });
  const args = ["-y", "-v", "error", ...before, "-i", "/in.wav", "-c", "copy", ...after, "/out.wav"];
  if (sync) {
    assert.equal(evalSyncFfmpeg(args, undefined,
      path => volume.existsSync(path) ? volume.readFileSync(path) as Buffer : undefined,
      (path, bytes) => { volume.writeFileSync(path, bytes); return true; }), "");
  } else {
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    } as never, volume);
    assert.equal(result.exitCode, 0, stderr);
  }
  return volume;
}

for (const sync of [false, true]) {
  for (const [flags, bitexact] of [
    [["+bitexact+autobsf"], true],
    [["autobsf+bitexact-autobsf"], true],
    [["+bitexact-autobsf+autobsf"], true],
    [["-bitexact"], false],
    [["+bitexact-bitexact"], false],
    [["+bitexact", "-bitexact"], false],
    [["+bitexact", "+autobsf"], true],
    [["+bitexact", "autobsf"], false],
    [["+bitexact", "-autobsf"], true],
    [["+bitexact-bitexact".repeat(1024)], false]
  ] as const) {
    it(`composes WAV format flags ${flags[0].length > 100 ? "long sequence" : flags.join(" ")} (${sync ? "sync" : "async"})`, async () => {
      const volume = await copy([], flags.flatMap(flag => ["-fflags", flag]), sync);
      const output = volume.readFileSync("/out.wav") as Buffer;
      assert.equal(output.includes(Buffer.from("Lavf")), !bitexact);
      assert.deepEqual(parseAudio(output).nodes.find(node => node.type === "data")!.data,
        parseAudio(input).nodes.find(node => node.type === "data")!.data);
    });
  }
  it(`keeps input format flags out of WAV output (${sync ? "sync" : "async"})`, async () => {
    const volume = await copy(["-fflags", "+bitexact-autobsf"], [], sync);
    assert.ok((volume.readFileSync("/out.wav") as Buffer).includes(Buffer.from("Lavf")));
  });
}

it("resets bitexact between WAV outputs", async () => {
  const volume = await copy([], ["-fflags", "+bitexact+autobsf", "/exact.wav", "-c", "copy"], false);
  assert.equal((volume.readFileSync("/exact.wav") as Buffer).includes(Buffer.from("Lavf")), false);
  assert.equal((volume.readFileSync("/out.wav") as Buffer).includes(Buffer.from("Lavf")), true);
});

for (const flag of ["", "+", "bitexact+", "bitexact++autobsf", "bitexactautobsf", "+genpts", "bitexact+unknown"]) {
  it(`rejects unsupported or incomplete format flags ${JSON.stringify(flag)}`, async () => {
    await assert.rejects(copy([], ["-fflags", flag], false), /fflags/);
  });
}
