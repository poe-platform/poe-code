import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const bytes = encodeWav({ sampleRate: 8, channels: [new Float64Array(4)] });
  await writeFuseFile(fs, "/in.wav", bytes);
  let stdout = "", stderr = "";
  const reads: number[] = [];
  const result = await createSoxCommand({ limits }).execute({
    args, cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    inputBudget: { maxBytes: 1024, check(bytes: number) { reads.push(bytes); } },
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/in.wav")).toEqual(bytes);
  return { exitCode: result.exitCode, stdout, stderr, reads };
}

// SoX 14.4.2 documents --i and --info as first-argument inspection aliases.
it("accepts --info for scalar inspection with one input read", async () => {
  const result = await run(["--info", "-r", "in.wav"]);
  expect(result).toMatchObject({ exitCode: 0, stdout: "8\n", stderr: "" });
  expect(result.reads).toHaveLength(1);
  expect(result).toEqual(await run(["--i", "-r", "in.wav"]));
});

it.each<{ args: string[]; limits?: Partial<SoxLimits> }>([
  { args: ["in.wav"] },
  { args: ["missing.wav"] },
  { args: ["-z", "in.wav"] },
  { args: ["-r", "in.wav"], limits: { maxInputBytes: 1 } },
  { args: ["-r", "in.wav"], limits: { maxOutputBytes: 1 } },
  { args: ["in.wav", "in.wav"], limits: { maxFiles: 1 } }
])("preserves inspection reports, errors, and limits: $args $limits", async ({ args, limits }) => {
  expect(await run(["--info", ...args], limits)).toEqual(await run(["--i", ...args], limits));
});

it("only dispatches inspection from the first argument", async () => {
  const result = await run(["-D", "--info", "-r", "in.wav"]);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", reads: [] });
  expect(result.stderr).toContain("Unknown option --info");
});
