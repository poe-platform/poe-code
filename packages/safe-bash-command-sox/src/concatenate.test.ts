import { expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import { combineAudio } from "./combine.js";
import { AudioMemory } from "./memory.js";
import reference from "./concatenate-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded combination: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  for (const [name, hex] of Object.entries(fixture.files))
    await writeFuseFile(fs, "/" + name, Buffer.from(hex, "hex"));
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createSoxCommand().execute({
    command: "sox", args: fixture.args, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } }
  } satisfies CommandContext);
  expect(result.exitCode).toBe(fixture.exitCode);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
  expect(stdout).toEqual([]);
  if (fixture.exitCode === 0)
    expect(Buffer.from(await readFuseFile(fs, "/out371.raw")).toString("hex")).toBe(fixture.hex);
  else
    await expect(readFuseFile(fs, "/out371.raw")).rejects.toThrow("ENOENT");
});

it("rejects incompatible inputs before concatenation work or allocation", () => {
  const check = vi.fn(), charge = vi.fn(), reserve = vi.fn(() => () => {});
  const memory = new AudioMemory({ reserve });
  try {
    expect(() => combineAudio([
      { sampleRate: 8000, channels: [Float64Array.of(.25)] },
      { sampleRate: 16000, channels: [Float64Array.of(.5), Float64Array.of(.5)] }
    ], "concatenate", check, charge, memory)).toThrow("Input files must have the same sample-rate");
    expect(check).not.toHaveBeenCalled();
    expect(charge).not.toHaveBeenCalled();
    expect(reserve).not.toHaveBeenCalled();
  } finally { memory.release(); }
});
