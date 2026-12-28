import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createTimeoutCommand } from "./index.js";

// Recorded GNU coreutils 9.4/9.10 diagnostics in C.UTF-8. Real U+FFFD
// must remain distinct from each malformed byte sequence.
const operands = [
  ["ff", "\\377"], ["80", "\\200"], ["c3", "\\303"],
  ["efbfbd", "�"], ["cebb", "λ"], ["626164", "bad"],
  ["cebbffefbfbdc3", "λ\\377�\\303"],
] as const;

for (const [hex, displayed] of operands) {
  for (const prefix of ["", "-k", "-vk", "--kill-after", "--kill-after=", "--k="]) {
    for (const attached of prefix === "-k" || prefix === "-vk" ? [false, true] : [prefix.endsWith("=")]) {
      test(`duration diagnostic retains bytes ${hex}, ${prefix || "main"}, attached=${attached}`, async () => {
        const bytes = Buffer.from(hex, "hex");
        const value = shellValueFromBytes(attached ? Buffer.concat([Buffer.from(prefix), bytes]) : bytes);
        const args = createCommandArguments(prefix
          ? [...(attached ? [] : [prefix]), value, "10", "child"]
          : ["--", value, "child"]);
        const stderr: Buffer[] = [];
        const fs = createMemoryFuseFileSystem();
        try {
          const result = await createTimeoutCommand().execute({
            command: "timeout", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C.UTF-8" },
            fs, stdin: toByteSource(""), signal: new AbortController().signal,
            stdout: { async write() { assert.fail("invalid duration wrote stdout"); } },
            stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
            async invoke() { assert.fail("invalid duration launched a child"); },
          });
          assert.equal(result.exitCode, 125);
          assert.deepEqual(Buffer.concat(stderr), Buffer.from(
            `timeout: invalid time interval ‘${displayed}’\nTry 'timeout --help' for more information.\n`,
          ));
        } finally { await fs.destroy(); }
      });
    }
  }
}

test("escaped duration diagnostics still obey the output byte limit", async () => {
  const args = createCommandArguments([shellValueFromBytes(Uint8Array.of(255)), "child"]);
  const fs = createMemoryFuseFileSystem();
  const expected = "timeout: invalid time interval ‘\\377’\nTry 'timeout --help' for more information.\n";
  try {
    await assert.rejects(Promise.resolve(createTimeoutCommand({
      limits: { maxOutputBytes: Buffer.byteLength(expected) - 1 },
    }).execute({
      command: "timeout", args: args.args, argumentValues: args, cwd: "/", env: { LC_ALL: "C.UTF-8" },
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write() { assert.fail("oversized diagnostic was written"); } },
      async invoke() { assert.fail("invalid duration launched a child"); },
    })), { code: "EFBIG" });
  } finally { await fs.destroy(); }
});
