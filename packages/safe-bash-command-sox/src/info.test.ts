import { readFileSync } from "node:fs";
import { expect, it, onTestFinished } from "vitest";
import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { createSoxCommand, type SoxLimits } from "./index.js";
import reference from "./info-reference.json" with { type: "json" };

async function run(args: string[], limits?: Partial<SoxLimits>) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const a = encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] });
  await writeFuseFile(fs, "/a.wav", a);
  await writeFuseFile(fs, "/b.wav", encodeWav({ sampleRate: 16000, channels: [new Float64Array(800)] }));
  for (const [name, bitsPerSample, float] of [["u8", 8, false], ["f32", 32, true], ["f64", 64, true]] as const) {
    await writeFuseFile(fs, `/${name}.wav`, encodeWav({ sampleRate: 8000, channels: [new Float64Array(800)] }, { bitsPerSample, float }));
  }
  for (const ext of ["aiff", "au"]) {
    await writeFuseFile(fs, `/a.${ext}`, readFileSync(new URL(`./fixtures/info/a.${ext}`, import.meta.url)));
  }
  for (const [name, encoding] of [["mulaw", 1], ["alaw", 27]] as const) {
    const bytes = readFileSync(new URL("./fixtures/info/a.au", import.meta.url));
    bytes.writeUInt32BE(encoding, 12);
    await writeFuseFile(fs, `/${name}.au`, bytes);
  }
  let stdout = "", stderr = "";
  const result = await createSoxCommand(limits ? { limits } : {}).execute({
    args: ["--i", ...args], cwd: "/", env: {}, fs, signal: new AbortController().signal,
    stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext);
  expect(await readFuseFile(fs, "/a.wav")).toEqual(a);
  return { exitCode: result.exitCode, stdout, stderr };
}
it.each(reference.cases)("matches SoX 14.4.2 inspection: $args", async ({ args, ...expected }) => {
  expect(await run(args)).toEqual(expected);
});
it.each([
  { args: ["-T", "-D", "a.wav", "b.wav"], limits: { maxFiles: 1 }, message: "Expected bounded input files" },
  { args: ["-T", "-D", "a.wav", "b.wav"], limits: { maxInputBytes: 2000 }, message: "EFBIG" },
  { args: ["a.wav"], limits: { maxOutputBytes: 100 }, message: "Output byte limit exceeded" },
  { args: ["-T", "-D", "a.wav"], limits: { maxOutputBytes: 2 }, message: "Output byte limit exceeded" },
  { args: ["-z", "a.wav"], limits: {}, message: "Unsupported info option" }
])("preserves limits and rejects unsupported flags: $args", async ({ args, limits, message }) => {
  const result = await run(args, limits);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain(message);
});

it("suppresses file diagnostics at verbosity zero while preserving failure status", async () => {
  expect(await run(["-V0", "missing.wav"])).toEqual({ exitCode: 1, stdout: "", stderr: "" });
  const audible = await run(["-V0", "-V", "missing.wav"]);
  expect(audible.exitCode).toBe(1);
  expect(audible.stderr).toContain("ENOENT");
});
it.each(["-V-1", "-V1.5", "-V2x", "-Vx", "-VV"])("rejects invalid verbosity: %s", async (option) => {
  const result = await run([option, "a.wav"]);
  expect(result.exitCode).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toContain("not a non-negative integer");
});
it("does not consume the following operand as an optional verbosity argument", async () => {
  const result = await run(["-V", "2", "a.wav"]);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("ENOENT");
});
