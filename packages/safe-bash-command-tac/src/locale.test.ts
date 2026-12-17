import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createTacCommand } from "./index.js";

// Recorded GNU coreutils tac 9.4, Linux/glibc. No native process runs in tests.
for (const { env, matches, rangeError = false } of [
  { env: { LC_ALL: "en_US.UTF-8" }, matches: true },
  { env: { LANG: "en_US.UTF-8" }, matches: true },
  { env: { LC_CTYPE: "C.UTF-8", LC_COLLATE: "en_US.UTF-8", LANG: "C" }, matches: true },
  { env: { LC_ALL: "en_US.UTF-8", LC_COLLATE: "C", LC_CTYPE: "C" }, matches: true },
  { env: { LC_ALL: "C.UTF-8", LC_COLLATE: "en_US.UTF-8" }, matches: false, rangeError: true },
  { env: { LC_COLLATE: "C", LANG: "en_US.UTF-8" }, matches: false, rangeError: true },
  { env: { LC_ALL: "", LC_COLLATE: "", LANG: "en_US.UTF-8" }, matches: true },
]) {
  for (const separator of ["[a-z]", "[[=e=]]", "[[.e.]]", "[à-ø]"]) {
    test(`tac locale ${JSON.stringify(env)}: ${separator}`, async () => {
      const values = createCommandArguments(["-rs", separator]);
      const stdout: number[] = [], stderr: number[] = [];
      const result = await createTacCommand().execute({
        command: "tac", args: values.args, argumentValues: values, cwd: "/", env,
        fs: createMemoryFuseFileSystem(), stdin: toByteSource("Xé:Z"),
        stdout: { async write(bytes) { stdout.push(...bytes); } },
        stderr: { async write(bytes) { stderr.push(...bytes); } },
        signal: new AbortController().signal,
      });
      const invalid = rangeError && separator === "[à-ø]";
      assert.equal(result.exitCode, invalid ? 1 : 0);
      assert.deepEqual(stdout, [...new TextEncoder().encode(invalid ? ""
        : matches && separator !== "[[.e.]]" ? ":ZXé" : "Xé:Z")]);
      assert.equal(new TextDecoder().decode(Uint8Array.from(stderr)),
        invalid ? "tac: Invalid collation character\n" : "");
    });
  }
}
