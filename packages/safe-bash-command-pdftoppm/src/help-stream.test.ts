import { expect, it } from "vitest";
import type { CommandContext } from "safe-bash-contracts";
import { createPdftoppmCommand, createPdftocairoCommand } from "./index.js";

for (const create of [createPdftoppmCommand, createPdftocairoCommand]) {
  const flags = ["-h", "-help", "--help", "-?", "-v", "--version"];
  for (const args of flags.flatMap(flag => [[flag], [flag, "-"], [flag, "in.pdf"]])) {
    it(`${create().name} handles ${args.join(" ")} without acquiring input`, async () => {
      let reads = 0;
      let stdout = "";
      let stderr = "";
      const decoder = new TextDecoder();
      const context = {
        args, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: { [Symbol.asyncIterator]() { reads++; throw new Error("stdin must not be acquired"); } },
        fs: { async readFile() { reads++; throw new Error("file must not be read"); } },
        stdout: { async write(bytes: Uint8Array) { stdout += decoder.decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += decoder.decode(bytes); } }
      } as unknown as CommandContext;
      expect((await create().execute(context)).exitCode).toBe(0);
      expect(reads).toBe(0);
      if (args[0] === "-v" || args[0] === "--version") {
        expect(stdout).toBe("");
        expect(stderr).toBe(`${create().name} version 24.08.0\n`);
      }
    });
  }
}
