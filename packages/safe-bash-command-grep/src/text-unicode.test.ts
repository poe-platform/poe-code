import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { RegexExecutor } from "safe-bash-regex-engine/execution/portable";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommands } from "./grep.js";

// Exact output bytes and statuses recorded with GNU grep 3.11, LC_ALL=C.
// Native grep is not needed to run these tests.
const cases = [
  { name: "real Unicode", flags: "-aFob", pattern: "é", input: "c3a90ac383c2a90a610a", output: "303ac3a90a", code: 0 },
  { name: "real Unicode BRE", flags: "-aob", pattern: "é", input: "c3a90ac383c2a90a610a", output: "303ac3a90a", code: 0 },
  { name: "mojibake rejection", flags: "-aFob", pattern: "é", input: "c383c2a90a", output: "", code: 1 },
  { name: "mojibake BRE rejection", flags: "-aob", pattern: "é", input: "c383c2a90a", output: "", code: 1 },
  { name: "whole output line", flags: "-a", pattern: "é", input: "78c3a90a", output: "78c3a90a", code: 0 },
  { name: "repeated byte offsets", flags: "-aEob", pattern: "é|😀", input: "78c3a9f09f9880c3a90a", output: "313ac3a90a333af09f98800a373ac3a90a", code: 0 },
  { name: "default fixed Unicode", flags: "-Fob", pattern: "é", input: "c3a90ac383c2a90a", output: "303ac3a90a", code: 0 },
  { name: "default BRE Unicode", flags: "-ob", pattern: "é", input: "c3a90ac383c2a90a", output: "303ac3a90a", code: 0 },
  { name: "ASCII", flags: "-aFob", pattern: "a", input: "c3a90a610a", output: "333a610a", code: 0 },
  { name: "NUL and invalid bytes retained", flags: "-ab", pattern: "é", input: "ff00c3a9800a", output: "303aff00c3a9800a", code: 0 },
  { name: "Unicode offset after invalid bytes", flags: "-aFob", pattern: "é", input: "ff00c3a9800a", output: "323ac3a90a", code: 0 },
  { name: "invalid bytes do not become Unicode", flags: "-aFob", pattern: "é", input: "e90a", output: "", code: 1 },
  { name: "BOM is a literal", flags: "-aFob", pattern: "\ufeffé", input: "c3a90aefbbbfc3a90a", output: "333aefbbbfc3a90a", code: 0 },
  { name: "explicit text dot preserves raw bytes", flags: "-aob", pattern: ".", input: "ff00610a", output: "303aff0a313a000a323a610a", code: 0 },
] as const;

for (const fixture of cases) {
  for (const form of ["inline", "-e", "-f"] as const) {
    test(`grep text ${fixture.name}, ${form}`, async t => {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input", Buffer.from(fixture.input, "hex"));
      await writeFuseFile(fs, "/patterns", Buffer.from(fixture.pattern + "\n"));
      const args = createCommandArguments([fixture.flags,
        ...(form === "inline" ? [fixture.pattern] : form === "-e" ? ["-e", fixture.pattern] : ["-f", "/patterns"]), "/input"]);
      const executor = new RegexExecutor(createBoundedRegexProvider());
      t.after(() => executor.dispose());
      const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
      const result = await createGrepCommands(executor, { ergonomicRegex: true })[0]!.execute({
        command: "grep", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C" }, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
      });
      assert.deepEqual({ code: result.exitCode, stdout: Buffer.concat(stdout).toString("hex"), stderr: Buffer.concat(stderr).toString("hex") },
        { code: fixture.code, stdout: fixture.output, stderr: "" });
    });
  }
}
