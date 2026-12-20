import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixtures from "./fixtures/audio-frame-positions.json" with { type: "json" };

// Recorded FFprobe 5.1.4 PCM16 results, using the FFmpeg n7.1 output schema.
for (const { inputHex, limits, cases } of fixtures) {
  for (const { name, args, expected } of cases) {
    it(`reports frame packet offsets for ${name}`, async ({ onTestFinished }) => {
      const bytes = Buffer.from(inputHex, "hex");
      const fs = createMemoryFuseFileSystem();
      onTestFinished(() => fs.destroy());
      await writeFuseFile(fs, args.at(-1)!, bytes);
      let output = "", diagnostic = "";
      const result = await createFfprobeCommand({ limits }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal, stdin: (async function* () {})(),
        stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
      });
      expect(result.exitCode, diagnostic).toBe(0);
      expect(diagnostic).toBe("");
      expect(JSON.parse(output)).toEqual(expected);
    });
  }
}

it("preserves frame offsets through the synchronous probe API", () => {
  const { inputHex, cases } = fixtures[0]!;
  const { args, expected } = cases[0]!;
  const bytes = Buffer.from(inputHex, "hex");
  expect(JSON.parse(evalSyncFfprobe(bytes, args, () => bytes)!)).toEqual(expected);
});
