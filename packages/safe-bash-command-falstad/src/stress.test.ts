import { expect, test } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-platform/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-platform/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "@poe-platform/safe-bash/contracts";
import { registerYieldCheckpoint } from "@poe-platform/safe-bash/contracts/yield";
import { createFalstadCommand } from "./index.js";

const source = "R 0 0 -32 0 0 0 40 5 0\nr 0 0 80 0 0 1000\nr 80 0 80 80 0 1000\ng 80 80 80 96 0";

async function run(input: string, args: string[] = [], signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/result.json", new TextEncoder().encode("previous result"));
  let stdout = "", stderr = "";
  const result = await createFalstadCommand().execute({ command: "falstad", args: createCommandArguments(args).args,
    cwd: "/", env: {}, fs, signal, stdin: toByteSource(input),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
  return { ...result, stdout, stderr, fs };
}

test("electrical overflow cannot become successful JSON with null measurements", async () => {
  const input = "c 0 0 80 0 0 1e308 1e308\ng 0 0 0 16 0\nr 80 0 0 0 0 1000";
  const result = await run(input, ["--format", "json", "-o", "result.json"]);
  expect(result.exitCode).toBe(1);
  expect(new TextDecoder().decode(await readFuseFile(result.fs, "/result.json"))).toBe("previous result");
});

test("unsupported prototype element records cannot produce successful JSON", async () => {
  const result = await run("constructor 0 0 0 0 0", ["--format", "json"]);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("unsupported element") });
});

test("cancellation during simulation preserves its exact reason", async () => {
  const controller = new AbortController(), reason = { stop: "simulation" };
  let checkpoints = 0;
  registerYieldCheckpoint(controller.signal, () => { if (++checkpoints === 3) controller.abort(reason); });
  await expect(run(source, ["--time", "0.01", "--format", "json"], controller.signal)).rejects.toBe(reason);
  expect(checkpoints).toBe(3);
});

test("invalid UTF-8 produces no partial output", async () => {
  const fs = createMemoryFuseFileSystem();
  let stdout = "";
  const result = await createFalstadCommand().execute({ command: "falstad", args: createCommandArguments([]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(new Uint8Array([0xc3, 0x28])),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } }, stderr: { async write() {} } });
  expect(result.exitCode).toBe(1);
  expect(stdout).toBe("");
});
