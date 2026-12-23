import { expect, it, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand } from "./index.js";
import reference from "./dcshift-limiter-reference.json" with { type: "json" };

it.each(reference.cases)("matches recorded dcshift limiter: $name", async fixture => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const input = Buffer.from(reference.inputs[fixture.input as keyof typeof reference.inputs], "hex");
  await writeFuseFile(fs, "/in.raw", input);
  const format = ["-t", "raw", "-r", String(fixture.rate), "-c", "2", "-b", "32", "-e", "signed-integer", "-L"];
  const stderr: Uint8Array[] = [];
  const stdout: Uint8Array[] = [];
  let retained = 0;
  const result = await createSoxCommand({ limits: {
    maxSamples: 64, maxWorkSamples: 1024, maxInputBytes: 256, maxOutputBytes: 256
  } }).execute({
    command: "sox", args: ["-D", ...format, "/in.raw", ...format, "/output.wav", ...fixture.effects],
    cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async bytes => { stdout.push(bytes.slice()); } },
    stderr: { write: async bytes => { stderr.push(bytes.slice()); } },
    memoryBudget: { reserve(bytes) { retained += bytes; return () => { retained -= bytes; }; } }
  } satisfies CommandContext);
  expect(result.exitCode, Buffer.concat(stderr).toString()).toBe(fixture.exitCode);
  expect(Buffer.concat(stderr).toString()).toBe(fixture.stderr);
  const output = await readFuseFile(fs, "/output.wav");
  expect(Buffer.from(output).toString("hex")).toBe(fixture.hex);
  expect(output).toHaveLength(input.length);
  expect(Buffer.from(await readFuseFile(fs, "/in.raw"))).toEqual(input);
  expect(stdout).toEqual([]);
  expect(retained).toBe(0);
});
