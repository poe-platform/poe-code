import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./multiply-reference.json" with { type: "json" };

it.each([
  ...reference.cases,
  {
    name: "signed half steps and exact products",
    channels: [2, 2, 2],
    inputs: [[1, -1, 3, -3, 16, -16], Array(6).fill(1073741824), Array(6).fill(1073741824)],
    output: [1, -1, 1, -1, 4, -4], stderr: ""
  },
  {
    name: "zero extension after intermediate clipping",
    channels: [1, 1, 1],
    inputs: [[-2147483648, -2147483648], [-2147483648, -2147483648], [-2147483648]],
    output: [-2147483647, 0],
    stderr: "sox WARN sox: mix-combining clipped 2 samples; decrease volume?\n"
  },
  {
    name: "zero extension of the first input",
    channels: [1, 1, 1],
    inputs: [[1], [1073741824, 1073741824], [1073741824, 1073741824]],
    output: [1, 0], stderr: ""
  },
  {
    name: "missing channels multiply by zero",
    channels: [2, 1, 2],
    inputs: [[1, -1], [1073741824], [1073741824, 1073741824]],
    output: [1, 0], stderr: "sox WARN sox: Input files don't have the same # channels\n"
  }
])("multiplies with PCM32 rounding and saturation at each step: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const args = ["-D", "--combine", "multiply"];
  for (const [index, samples] of fixture.inputs.entries()) {
    const channels = fixture.channels[index]!;
    const name = `/in${index}.wav`;
    await writeFuseFile(fs, name, encodeWav({ sampleRate: 8000,
      channels: Array.from({ length: channels }, (_, channel) =>
        Float64Array.from(samples.filter((_, i) => i % channels === channel), sample => sample / 2 ** 31))
    }, { bitsPerSample: 32 }));
    args.push(name);
  }
  args.push("-t", "raw", "-L", "-e", "signed-integer", "-b", "32", "/out.raw");
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  const output = Buffer.from(await readFuseFile(fs, "/out.raw"));
  expect(Array.from({ length: output.length / 4 }, (_, index) => output.readInt32LE(index * 4)))
    .toEqual(fixture.output);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
});
