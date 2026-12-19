import { encodeWav } from "@poe-code/audio-ast";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import type { CommandContext } from "safe-bash-contracts";
import { expect, it, onTestFinished, vi } from "vitest";
import { createSoxiCommand } from "./index.js";

it("keeps encoding linear and preserves output limits through the pinned SoX dependency", async () => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  await writeFuseFile(fs, "/in.wav", encodeWav({
    sampleRate: 8000, channels: [new Float64Array(8)]
  }, { bitsPerSample: 32 }));
  let stdout = "", stderr = "";
  const context = {
    args: ["-r", ...Array<string>(64).fill("in.wav")], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { write: async (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); } },
    stderr: { write: async (bytes: Uint8Array) => { stderr += new TextDecoder().decode(bytes); } }
  } as unknown as CommandContext;
  expect(await createSoxiCommand().execute(context)).toEqual({ exitCode: 0 });
  const plain = stdout;
  expect(plain).toBe("8000\n".repeat(64));
  expect(stderr).toBe("");
  stdout = "";
  const encode = TextEncoder.prototype.encode;
  let encodedBytes = 0;
  const spy = vi.spyOn(TextEncoder.prototype, "encode").mockImplementation(function (this: TextEncoder, text) {
    const bytes = encode.call(this, text);
    if (text?.startsWith("8000\n")) encodedBytes += bytes.length;
    return bytes;
  });
  try {
    expect(await createSoxiCommand({ limits: { maxOutputBytes: 320 } }).execute(context)).toEqual({ exitCode: 0 });
  } finally {
    spy.mockRestore();
  }
  expect(stdout).toBe(plain);
  expect(stderr).toBe("");
  expect(encodedBytes).toBeGreaterThanOrEqual(320);
  expect(encodedBytes).toBeLessThanOrEqual(640);
  stdout = "";
  expect(await createSoxiCommand({ limits: { maxOutputBytes: 319 } }).execute(context)).toEqual({ exitCode: 1 });
  expect(stdout).toBe("8000\n".repeat(63));
  expect(stderr).toBe("soxi: Output byte limit exceeded\n");
});
