import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import type { CommandContext } from "safe-bash-contracts";
import { it, expect, onTestFinished } from "vitest";
import { createSoxiCommand, createSoxiCommands, soxiCommands } from "./index.js";
it("owns the soxi registration and validates limits", () => {
  expect(createSoxiCommand().name).toBe("soxi");
  expect(createSoxiCommands()).toHaveLength(1);
  expect(soxiCommands().name).toBe("soxi-commands");
  expect(() => createSoxiCommand({ limits: { maxSamples: 0 } })).toThrow();
});

it("exposes shared totals and preserves error status through the soxi entry point", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] });
  await writeFuseFile(fs, "/a.wav", bytes);
  let stdout = "", stderr = "";
  const context = {
    args: ["-s", "-TD", "a.wav", "a.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toBe("0.200000\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/a.wav")).toEqual(bytes);
  stdout = "";
  expect(await createSoxiCommand({ limits: { maxFiles: 1 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toBe("soxi: Expected bounded input files\n");
});

it("forwards precision, quiet failures, and literal option-like filenames", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] }, { bitsPerSample: 32, float: true });
  await writeFuseFile(fs, "/-h", bytes);
  let stdout = "", stderr = "";
  const context = {
    args: ["-V0", "-bp", "--", "-h"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 0 });
  expect(stdout).toBe("25\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/-h")).toEqual(bytes);
  stdout = "";
  expect(await createSoxiCommand().execute({ ...context, args: ["-V0", "missing.wav"] })).toEqual({ exitCode: 1 });
  expect(stdout).toBe("");
  expect(stderr).toBe("");
});
