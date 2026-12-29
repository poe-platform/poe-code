import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { RegexExecutor } from "safe-bash-regex-engine/execution/portable";
import { createBoundedRegexProvider } from "safe-bash-regex-engine/execution/bounded-provider";
import { createGrepCommands } from "./grep.js";

// GNU grep 3.11 expectations, with no host processes or disk fixtures.
for (const locale of ["C", "C.UTF-8"]) {
  for (const [mode, pattern, repeated] of [
    ["E", "a*", true], ["E", "a?", false], ["G", "a\\{0,1\\}", false],
    ["E", "a+", true], ["F", "a", false],
  ] as const) {
    test(`grep preserves matches after high bytes: ${locale}, ${mode} ${pattern}`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const executor = new RegexExecutor(createBoundedRegexProvider());
      t.after(() => executor.dispose());
      const grep = createGrepCommands(executor)[0]!;
      for (const separator of ["80", "ff", "c2", "e2", "e282", "f0", "f09f98", "00", "20", "c3a9", "e282ac", "f09f9880"]) {
        for (const offsets of [false, true]) {
          const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
          const result = await grep.execute({
            command: "grep", args: [`-a${mode}o${offsets ? "b" : ""}`, pattern],
            cwd: "/", env: { LC_ALL: locale }, fs, signal: new AbortController().signal,
            stdin: toByteSource(Buffer.from(`61${separator}616161610a`, "hex")),
            stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
            stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
          });
          const start = 1 + separator.length / 2;
          const expected = repeated ? `${offsets ? "0:" : ""}a\n${offsets ? `${start}:` : ""}aaaa\n`
            : [0, start, start + 1, start + 2, start + 3].map(offset => `${offsets ? `${offset}:` : ""}a\n`).join("");
          assert.deepEqual({ code: result.exitCode, stdout: Buffer.concat(stdout), stderr: Buffer.concat(stderr) },
            { code: 0, stdout: Buffer.from(expected), stderr: Buffer.alloc(0) }, `${separator}, offsets=${offsets}`);
        }
      }
    });
  }
}
