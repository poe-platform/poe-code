import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import fixture from "./fixtures/id3v1-encoding.json" with { type: "json" };

const controls = Buffer.from(fixture.cases[0]!.inputHex, "hex");
for (const offset of [3, 33]) {
  controls.fill(32, controls.length - 128 + offset, controls.length - 128 + offset + 30);
  controls.set(new TextEncoder().encode("\tCafé\n\r\t"), controls.length - 128 + offset);
}
const samples = [...fixture.cases, {
  name: "ASCII controls", inputHex: controls.toString("hex"), limits: fixture.cases[0]!.limits,
  title: { format: { tags: { title: "\tCafé\n\r\t" } } },
  artist: { format: { tags: { artist: "\tCafé\n\r\t" } } }
}];

for (const sample of samples) for (const key of ["title", "artist"] as const) {
  it(`preserves ${sample.name} ID3v1 ${key} with automatic and explicit MP3 input`, async () => {
    const bytes = Buffer.from(sample.inputHex, "hex");
    for (const mode of ["auto", "explicit"]) {
      const args = ["-v", "error", "-show_entries", `format_tags=${key}`, "-of", "json",
        ...(mode === "explicit" ? ["-f", "mp3"] : []), "/in.mp3"];
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.mp3", bytes);
      let output = "", error = "";
      const result = await createFfprobeCommand({ limits: sample.limits }).execute({
        command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() {} },
        stdout: { async write(chunk) { output += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { error += new TextDecoder().decode(chunk); } }
      });
      expect(result.exitCode, error).toBe(0);
      expect(JSON.parse(output)).toEqual(sample[key]);
      expect(JSON.parse(evalSyncFfprobe(undefined, args, () => bytes)!)).toEqual(sample[key]);
    }
  });
}
