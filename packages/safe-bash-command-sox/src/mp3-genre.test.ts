import { parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { audioInfo, audioLimits, createSoxCommand } from "./index.js";
import { audioAnnotations } from "./annotations.js";
import reference from "./mp3-genre-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded MP3 genre reports without changing shared tags: $name", async fixture => {
  const bytes = Buffer.concat([Buffer.from(fixture.id3, "hex"), Buffer.from(reference.audio, "base64")]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.mp3", bytes);
  const audio = parseAudio(bytes);
  expect(audio.tags.genre).toBe(fixture.genre);
  expect((await audioAnnotations(audio, new AbortController().signal)).join("\n") + "\n")
    .toBe(fixture.outputs["-a"]);
  expect(audio.tags.genre).toBe(fixture.genre);
  for (const sox of [false, true]) for (const [flag, expected] of Object.entries(fixture.outputs)) {
    let stdout = "", stderr = "", live = 0;
    const context: CommandContext = {
      command: sox ? "sox" : "soxi",
      args: [...(sox ? ["--i"] : []), ...(flag ? [flag] : []), "in.mp3"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { write: async data => { stdout += new TextDecoder().decode(data); } },
      stderr: { write: async data => { stderr += new TextDecoder().decode(data); } },
      memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } }
    };
    // Metadata inspection must not decode PCM or consume the sample budget.
    const options = { limits: { maxSamples: 1 } };
    const exitCode = sox ? (await createSoxCommand(options).execute(context)).exitCode
      : await audioInfo(context, context.args, audioLimits(options));
    expect({ exitCode, stdout, stderr }).toEqual({ exitCode: 0, stdout: expected, stderr: "" });
    expect(live).toBe(0);
  }
});
