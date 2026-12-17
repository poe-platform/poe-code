import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import type { CommandContext } from "safe-bash-contracts";
import { it, expect, onTestFinished } from "vitest";
import { createSoxiCommand } from "./index.js";

it("forwards per-file failure counts and playlist reports from its published SoX dependency", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] });
  await writeFuseFile(fs, "/a.wav", bytes);
  await writeFuseFile(fs, "/bad.wav", new TextEncoder().encode("not audio"));
  await writeFuseFile(fs, "/list.m3u", new TextEncoder().encode("a.wav\na.wav\n"));
  let stdout = "", stderr = "";
  const context = {
    args: ["-V0", "-r", "a.wav", "missing.wav", "bad.wav", "a.wav"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 2 });
  expect(stdout).toBe("8000\n8000\n");
  expect(stderr).toBe("");
  stdout = "";
  expect(await createSoxiCommand().execute({ ...context, args: ["-TD", "list.m3u"] })).toEqual({ exitCode: 0 });
  expect(stdout).toBe("0.200000\n");
  expect(stderr).toBe("");
  expect(await readFuseFile(fs, "/a.wav")).toEqual(bytes);
});
