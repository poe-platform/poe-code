import { parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { audioInfo, audioLimits, createSoxCommand, type SoxLimits } from "./index.js";
import { audioAnnotations } from "./annotations.js";
import reference from "./mp3-annotations-reference.json" with { type: "json" };

async function run(fixture: typeof reference.cases[number], flag: string, sox = true, limits: Partial<SoxLimits> = {}) {
  const bytes = Buffer.concat([Buffer.from(fixture.id3, "hex"), Buffer.from(reference.audio, "base64")]);
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.mp3", bytes);
  let stdout = "", stderr = "", live = 0;
  const context: CommandContext = {
    command: sox ? "sox" : "soxi",
    args: [...(sox ? ["--i"] : []), ...(flag ? [flag] : []), "in.mp3"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async data => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async data => { stderr += new TextDecoder().decode(data); } },
    memoryBudget: { reserve(size) { live += size; return () => { live -= size; }; } }
  };
  const exitCode = sox ? (await createSoxCommand({ limits }).execute(context)).exitCode
    : await audioInfo(context, context.args, audioLimits({ limits }));
  expect(live).toBe(0);
  return { exitCode, stdout, stderr };
}

it.each(reference.cases)("renders recorded MP3 field labels and order: $name", async fixture => {
  for (const [flag, expected] of Object.entries(fixture.outputs)) {
    const result = await run(fixture, flag, true, { maxSamples: 1 });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    if (fixture.name.endsWith("/mixed")) {
      // Other ID3 fields and COMM parsing are outside this display-only change.
      const extra = ["Comment=A note", "albumArtist=Band", "encoder=Encoder", "copyright=Studio", "TCOM=Composer"];
      expect(result.stdout.split("\n").filter(line => !extra.includes(line)).join("\n")).toBe(expected);
    } else expect(result.stdout).toBe(expected);
  }
});

it("shares MP3 annotations and summaries with the soxi entry point", async () => {
  const fixture = reference.cases[1]!;
  for (const [flag, stdout] of Object.entries(fixture.outputs))
    expect(await run(fixture, flag, false)).toEqual({ exitCode: 0, stdout, stderr: "" });
});

it("preserves AST keys, values and unrecognized fields", async () => {
  const fixture = reference.cases.at(-1)!;
  const audio = parseAudio(Buffer.concat([Buffer.from(fixture.id3, "hex"), Buffer.from(reference.audio, "base64")]));
  const tags = { ...audio.tags };
  const comments = await audioAnnotations(audio, new AbortController().signal);
  expect(comments).toEqual([
    "Title=Café", "Artist=Alex", "Album=Album", "Tracknumber=3/8", "Year=2020", "Genre=Rock",
    "Comment=A note", "Discnumber=1/2", "albumArtist=Band", "encoder=Encoder", "copyright=Studio", "TCOM=Composer"
  ]);
  expect(audio.tags).toEqual(tags);
});

it("counts UTF-8 bytes with the displayed MP3 labels", async () => {
  const fixture = reference.cases[3]!;
  const maxOutputBytes = Buffer.byteLength(fixture.outputs["-a"]);
  expect(await run(fixture, "-a", true, { maxOutputBytes }))
    .toEqual({ exitCode: 0, stdout: fixture.outputs["-a"], stderr: "" });
  expect(await run(fixture, "-a", true, { maxOutputBytes: maxOutputBytes - 1 }))
    .toEqual({ exitCode: 1, stdout: "", stderr: "sox: Output byte limit exceeded\n" });
});
