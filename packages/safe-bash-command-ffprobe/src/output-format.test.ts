import { expect, it } from "vitest";
import { encodeWav, parseAudio } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";
import { probe } from "./probe.js";
import { formatTaggedAudio } from "./tag-format.js";

const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(8)] });
const aliases = ["-output_format", "-of", "-print_format"];
const selection = ["-show_entries", "stream=index", "/tiny.wav"];

async function execute(args: string[]) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/tiny.wav", bytes);
  let stdout = "", stderr = "";
  const result = await createFfprobeCommand().execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs,
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } }
  });
  return { ...result, stdout, stderr };
}

for (const writer of ["json", "json=compact=1"]) {
  it(`uses identical output and status for all writer aliases with ${writer}`, async () => {
    const control = await execute(["-of", writer, ...selection]);
    expect(control).toMatchObject({ exitCode: 0, stderr: "" });
    expect(JSON.parse(control.stdout).streams).toEqual([{ index: 0 }]);
    for (const alias of aliases) {
      const args = [alias, writer, ...selection];
      expect(await execute(args)).toEqual(control);
      expect(evalSyncFfprobe(bytes, args, () => bytes)).toBe(control.stdout);
    }
  });
}

it("keeps each alias on the optimized audio formatters", async () => {
  const audio = parseAudio(bytes);
  const tags = { count: 0, async *entries() {} };
  const expected = probe(bytes, ["-of", "json", ...selection]);
  for (const alias of aliases) {
    const args = [alias, "json", ...selection];
    expect(probe(bytes, args)).toBe(expected);
    let output = "";
    for await (const chunk of formatTaggedAudio(audio, bytes.length, args, tags)) output += chunk;
    expect(output).toBe(expected);
  }
});

it("lets the last writer win across mixed aliases", async () => {
  const expected = await execute(["-of", "json", ...selection]);
  for (let index = 0; index < aliases.length; index++) {
    const args = [aliases[index]!, "invalid", aliases[(index + 1) % aliases.length]!, "csv",
      aliases[(index + 2) % aliases.length]!, "json", ...selection];
    expect(await execute(args)).toEqual(expected);
    expect(evalSyncFfprobe(bytes, args, () => bytes)).toBe(expected.stdout);
    expect(probe(bytes, args)).toBe(expected.stdout);
  }
});

it("validates writer options equally through every alias", async () => {
  for (const writer of ["invalid", "json=unknown=1", "json=compact=bogus"]) {
    const expected = await execute(["-of", writer, ...selection]);
    expect(expected).toMatchObject({ exitCode: 1, stdout: "" });
    for (const alias of aliases) {
      expect(await execute([alias, writer, ...selection])).toEqual(expected);
    }
  }
  for (const alias of aliases) {
    expect(await execute([...selection, alias])).toMatchObject({
      exitCode: 1, stdout: "", stderr: expect.stringContaining(`Missing value for ${alias}`)
    });
    expect(() => probe(bytes, [...selection, alias])).toThrow(`Missing value for ${alias}`);
  }
});
