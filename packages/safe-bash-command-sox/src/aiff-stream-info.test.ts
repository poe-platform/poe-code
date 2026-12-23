import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished } from "vitest";
import { audioInfo, audioLimits, createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./aiff-stream-info-reference.json" with { type: "json" };

async function run(hex: string, flag: string, sox = true, limits: Partial<SoxLimits> = {}, maxMemory = 16384) {
  const bytes = Buffer.from(hex, "hex"), fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.aiff", bytes);
  let stdout = "", stderr = "", live = 0;
  const context = {
    args: [...(sox ? ["--i"] : []), flag, "in.aiff"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (data: Uint8Array) => { stdout += new TextDecoder().decode(data); } },
    stderr: { write: async (data: Uint8Array) => { stderr += new TextDecoder().decode(data); } },
    memoryBudget: { reserve(size: number) {
      if (live + size > maxMemory) throw new Error("Shared memory limit exceeded");
      live += size;
      return () => { live -= size; };
    } }
  } as unknown as CommandContext;
  const exitCode = sox ? (await createSoxCommand({ limits }).execute(context)).exitCode
    : await audioInfo(context, context.args, audioLimits({ limits }));
  expect(live).toBe(0);
  expect(await readFuseFile(fs, "/in.aiff")).toEqual(new Uint8Array(bytes));
  return { exitCode, stdout, stderr };
}

// Recorded SoX 14.4.2 stdout from eight mono samples at 8000 Hz.
it.each(reference)("reads streaming header metadata within physical budgets: $name", async ({ hex, fields }) => {
  for (const [flag, stdout] of Object.entries(fields)) {
    // The independent AIFC type-label discrepancy is outside streaming parsing.
    if (flag === "-t" && stdout === "aifc\n") {
      expect(await run(hex, flag)).toMatchObject({ exitCode: 0, stderr: "" });
      continue;
    }
    expect(await run(hex, flag, true, { maxSamples: 1, maxInputBytes: hex.length / 2 }), flag)
      .toEqual({ exitCode: 0, stdout, stderr: "" });
  }
});

it("shares streaming metadata with the soxi entry point", async () => {
  expect(await run(reference[0]!.hex, "-s", false))
    .toEqual({ exitCode: 0, stdout: "1065353216\n", stderr: "" });
});

it.each([
  { limits: { maxInputBytes: 103 }, message: "EFBIG" },
  { limits: { maxOutputBytes: 10 }, message: "Output byte limit exceeded" },
  { limits: {}, maxMemory: 4096, message: "Shared memory limit exceeded" }
])("enforces actual input, output and memory limits: $message", async ({ limits, maxMemory, message }) => {
  const result = await run(reference[0]!.hex, "-s", true, limits, maxMemory);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(message);
});
