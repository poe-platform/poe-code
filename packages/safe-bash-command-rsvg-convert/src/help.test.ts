import { expect, test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { decodePng } from "@poe-code/pdf-ast";
import { createRsvgConvertCommand } from "./index.js";

test("help aliases print identical usage without consuming stdin", async () => {
  const outputs: string[] = [];
  for (const option of ["--help", "-?"]) {
    const iterator = vi.fn(() => toByteSource("not SVG")[Symbol.asyncIterator]());
    let stdout = "";
    let stderr = "";
    const fs = createMemoryFuseFileSystem();
    try {
      const result = await createRsvgConvertCommand().execute({
        command: "rsvg-convert", args: createCommandArguments([option]).args,
        cwd: "/", env: {}, fs, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]: iterator },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      expect(result.exitCode).toBe(0);
      expect(stderr).toBe("");
      expect(iterator).not.toHaveBeenCalled();
      expect(stdout).toContain("Usage: rsvg-convert");
      outputs.push(stdout);
    } finally { await fs.destroy(); }
  }
  expect(outputs[1]).toBe(outputs[0]);
});

test.each(["--help", "-?"])("treats %s after -- as an input filename", async filename => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/${filename}`, new TextEncoder().encode('<svg width="2" height="3"/>'));
    const stdout: Uint8Array[] = [];
    let stderr = "";
    const result = await createRsvgConvertCommand().execute({
      command: "rsvg-convert", args: createCommandArguments(["--", filename]).args,
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource("not SVG"),
      stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    expect(result.exitCode).toBe(0);
    expect(stderr).toBe("");
    expect(decodePng(stdout[0]!)).toMatchObject({ width: 2, height: 3 });
  } finally { await fs.destroy(); }
});
