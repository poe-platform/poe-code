import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts";
import { createSoxCommand } from "../src/commands/sox/index.js";
import { decodePcm } from "../src/audio-ast.js";
import reference from "./fixtures/sox-rate-phase.json" with { type: "json" };

// Recorded mono PCM16 at 8000 Hz, 257 frames: an impulse at frame 96,
// and round(5000*sin(2*pi*i/13)) + round(1700*cos(2*pi*i/7)).
// Compare every frame, including startup and drain, across all four phases.
for (const fixture of reference.cases) {
  test(`bundled SoX preserves ${fixture.signal} phase alignment: ${fixture.args.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Buffer.from(reference.inputs[fixture.signal as keyof typeof reference.inputs], "base64");
    try {
      await writeFuseFile(fs, "/in.wav", input);
      const stderr: Uint8Array[] = [];
      const result = await createSoxCommand().execute({
        command: "sox", ...createCommandArguments(["-D", "/in.wav", "/out.wav", "rate", ...fixture.args]),
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(5000),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      assert.equal(Buffer.concat(stderr).length, 0);
      const actual = decodePcm(await readFuseFile(fs, "/out.wav"));
      const expected = decodePcm(Buffer.from(fixture.output, "base64"));
      assert.equal(actual.sampleRate, expected.sampleRate);
      assert.deepEqual(actual.channels, expected.channels);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.wav")), input);
    } finally {
      await fs.destroy();
    }
  });
}
