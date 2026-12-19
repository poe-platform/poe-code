import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished, vi } from "vitest";
import { createSoxCommand, type SoxLimits } from "./index.js";

async function run(args: string[], limits: Partial<SoxLimits> = {}) {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/é😀.wav", encodeWav({
    sampleRate: 8000, channels: [new Float64Array(8)]
  }, { bitsPerSample: 32 }));
  let stdout = "", stderr = "";
  const result = await createSoxCommand({ limits }).execute({
    args: ["--i", ...args], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext);
  return { exitCode: result.exitCode, stdout, stderr };
}

it.each([1, 8, 16, 32, 64])("encodes linear report bytes for %i inputs", async count => {
  const args = ["-r", ...Array<string>(count).fill("é😀.wav")];
  const plain = await run(args);
  expect(plain).toEqual({ exitCode: 0, stdout: "8000\n".repeat(count), stderr: "" });
  const encode = TextEncoder.prototype.encode;
  let encodedBytes = 0;
  const spy = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (this: TextEncoder, text) {
    const bytes = encode.call(this, text);
    if (text?.startsWith("8000\n")) encodedBytes += bytes.length;
    return bytes;
  });
  try {
    expect(await run(args)).toEqual(plain);
  } finally {
    spy.mockRestore();
  }
  expect(encodedBytes).toBeGreaterThanOrEqual(Buffer.byteLength(plain.stdout));
  expect(encodedBytes).toBeLessThanOrEqual(2 * Buffer.byteLength(plain.stdout));
});

it.each([
  { flags: ["-r"], output: "8000\n8000\n", prefix: "8000\n" },
  { flags: ["-Ts"], output: "16.000000\n", prefix: "" },
  { flags: ["-TD"], output: "0.002000\n", prefix: "" }
])("enforces exact cumulative UTF-8 limits for $flags", async ({ flags, output, prefix }) => {
  const args = [...flags, "é😀.wav", "é😀.wav"];
  const size = Buffer.byteLength(output);
  expect(await run(args, { maxOutputBytes: size }))
    .toEqual({ exitCode: 0, stdout: output, stderr: "" });
  expect(await run(args, { maxOutputBytes: size - 1 }))
    .toEqual({ exitCode: 1, stdout: prefix, stderr: "sox: Output byte limit exceeded\n" });
});

it("counts multibyte reports and the final total against one output limit", async () => {
  const single = await run(["é😀.wav"]);
  expect(single.exitCode).toBe(0);
  expect(single.stdout).toContain("Input File     : 'é😀.wav'");
  expect(Buffer.byteLength(single.stdout)).toBeGreaterThan(single.stdout.length);
  const args = ["é😀.wav", "é😀.wav"];
  const output = single.stdout.repeat(2) + "Total Duration of 2 files: 00:00:00.00\n";
  const size = Buffer.byteLength(output);
  expect(await run(args, { maxOutputBytes: size }))
    .toEqual({ exitCode: 0, stdout: output, stderr: "" });
  expect(await run(args, { maxOutputBytes: size - 1 }))
    .toEqual({ exitCode: 1, stdout: single.stdout.repeat(2), stderr: "sox: Output byte limit exceeded\n" });
  expect(await run(args, { maxOutputBytes: Buffer.byteLength(single.stdout) * 2 - 1 }))
    .toEqual({ exitCode: 1, stdout: single.stdout, stderr: "sox: Output byte limit exceeded\n" });
});

it("keeps the default 64-file limit", async () => {
  expect(await run(["-r", ...Array<string>(65).fill("é😀.wav")]))
    .toEqual({ exitCode: 1, stdout: "", stderr: "sox: Expected bounded input files\n" });
});
