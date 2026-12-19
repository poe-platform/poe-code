import { expect, it, onTestFinished } from "vitest";
import { decodePcm, encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";

async function run(samples: number[], bits: 16 | 32, effects: string[], stdin = false) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = encodeWav({
    sampleRate: 8000,
    channels: [Float64Array.from(samples, sample => sample / 2 ** (bits - 1))]
  }, { bitsPerSample: bits });
  await writeFuseFile(fs, "/in.wav", input);
  const stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox",
    args: [...(stdin ? ["-t", "wav", "-"] : ["in.wav"]),
      "-b", "32", "-e", "signed-integer", "out.wav", ...effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () { if (stdin) yield input; })(),
    stdout: { write: async () => {} },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(0);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(input);
  return {
    samples: Array.from(decodePcm(await readFuseFile(fs, "/out.wav")).channels[0]!, sample => sample * 2 ** 31),
    stderr: Buffer.concat(stderr).toString()
  };
}

// SoX 14.4.2 gain.c rounds each effect output to signed 32-bit samples.
it.each([false, true])("rounds between attenuation and recovery (stdin=%s)", async stdin => {
  const samples = [1, -1, 2, -2, 8, -8, 64, -64];
  expect(await run(samples, 16, ["gain", "-60", "gain", "60"], stdin)).toEqual({
    samples: [66000, -66000, 131000, -131000, 524000, -524000, 4194000, -4194000],
    stderr: ""
  });
  expect(await run([1, -1, 2, -2], 16, ["gain", "-110", "gain", "110"], stdin)).toEqual({
    samples: [0, 0, 0, 0], stderr: ""
  });
});

it("rounds signed half samples away from zero before the next gain", async () => {
  expect(await run([1, -1, 3, -3], 32,
    ["gain", "-6.020599913279624", "gain", "6.020599913279624"])).toEqual({
    samples: [2, -2, 4, -4], stderr: ""
  });
});

it("preserves single-stage quantization and clipping counts", async () => {
  expect(await run([1, -1, 2, -2], 16, ["gain", "-60"])).toEqual({
    samples: [66, -66, 131, -131], stderr: ""
  });
  expect(await run([24576, -24576, 8192, -8192], 16,
    ["gain", "6.020599913279624", "gain", "-6.020599913279624"])).toEqual({
    samples: [1073741824, -1073741824, 536870912, -536870912],
    stderr: "sox WARN gain: gain clipped 2 samples; decrease volume?\n"
  });
});
