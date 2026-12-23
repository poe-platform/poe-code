import { parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { audioInfo, audioLimits, createSoxCommand, type SoxLimits } from "./index.js";
import { audioAnnotations } from "./annotations.js";
import reference from "./mp3-title-newline-reference.json" with { type: "json" };

async function run(fixture: typeof reference.cases[number], flag: string, sox = true,
  limits: Partial<SoxLimits> = {}, signal = new AbortController().signal) {
  const bytes = Buffer.concat([Buffer.from(fixture.id3, "hex"), Buffer.from(reference.audio, "base64")]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.mp3", bytes);
  let stdout = "", stderr = "", live = 0;
  const context: CommandContext = {
    command: sox ? "sox" : "soxi",
    args: [...(sox ? ["--i"] : []), ...(flag ? [flag] : []), "in.mp3"], cwd: "/", env: {}, fs,
    signal, stdin: (async function* () {})(),
    stdout: { write: async data => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async data => { stderr += new TextDecoder().decode(data); } },
    memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } }
  };
  try {
    const exitCode = sox ? (await createSoxCommand({ limits }).execute(context)).exitCode
      : await audioInfo(context, context.args, audioLimits({ limits }));
    return { exitCode, stdout, stderr };
  } finally {
    expect(live).toBe(0);
  }
}

it.each(reference.cases)("keeps MP3 annotation records intact: $name", async fixture => {
  for (const sox of [true, false]) {
    for (const [flag, stdout] of Object.entries(fixture.outputs)) {
      // Inspection must not decode the 97,920 PCM samples.
      expect(await run(fixture, flag, sox, { maxSamples: 1 }))
        .toEqual({ exitCode: 0, stdout, stderr: "" });
    }
  }
});

it("preserves embedded newlines in the MP3 AST", async () => {
  const fixture = reference.cases[0]!;
  const audio = parseAudio(Buffer.concat([Buffer.from(fixture.id3, "hex"), Buffer.from(reference.audio, "base64")]));
  expect(await audioAnnotations(audio, new AbortController().signal)).toEqual(["Title=First Second"]);
  expect(audio.tags).toEqual({ title: "First\nSecond" });
});

it("accounts for the flattened annotation output", async () => {
  const fixture = reference.cases[0]!;
  const maxOutputBytes = Buffer.byteLength(fixture.outputs["-a"]);
  expect(await run(fixture, "-a", true, { maxOutputBytes }))
    .toEqual({ exitCode: 0, stdout: fixture.outputs["-a"], stderr: "" });
  expect(await run(fixture, "-a", true, { maxOutputBytes: maxOutputBytes - 1 }))
    .toEqual({ exitCode: 1, stdout: "", stderr: "sox: Output byte limit exceeded\n" });
});

it("honors cancellation during MP3 inspection", async () => {
  const controller = new AbortController();
  const reason = new Error("MP3 inspection cancelled");
  controller.abort(reason);
  await expect(run(reference.cases[0]!, "-a", true, {}, controller.signal)).rejects.toBe(reason);
});
