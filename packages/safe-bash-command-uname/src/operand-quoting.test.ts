import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createBytePipe } from "safe-bash-contracts";
import { createUnameCommand } from "./index.js";

// GNU coreutils C-locale diagnostics. Double quotes stay literal inside single quotes.
const cases = [
  ["a'b", "a\\'b"], ["a\\b", "a\\\\b"],
  ["a\x01b", "a\\001b"], ["a\x07b", "a\\ab"], ["a\bb", "a\\bb"],
  ["a\tb", "a\\tb"], ["a\nb", "a\\nb"], ["a\vb", "a\\vb"],
  ["a\fb", "a\\fb"], ["a\rb", "a\\rb"], ["a\x1bb", "a\\033b"],
  ["a\x1fb", "a\\037b"], ["a\x7fb", "a\\177b"],
  ["plain", "plain"], ["a b", "a b"], ['a"b', 'a"b'], ["", ""],
  ["'\\\n\t", "\\'\\\\\\n\\t"],
  ["\n".repeat(20_000), "\\n".repeat(20_000)],
] as const;

for (const [index, [operand, quoted]] of cases.entries()) {
  for (const terminated of [false, true]) {
    for (const posix of [false, true]) {
      test(`uname quotes operand ${index}, --: ${terminated}, POSIXLY_CORRECT: ${posix}`, async () => {
        const args = Object.freeze([...(terminated ? ["--"] : []), operand, "-s", "second"]);
        const chunks: Uint8Array[] = [];
        let live = 0;
        const result = await createUnameCommand().execute({
          command: "uname", args, cwd: "/",
          env: posix ? { POSIXLY_CORRECT: "" } : {},
          fs: createMemoryFuseFileSystem(), stdin: createBytePipe().readable,
          signal: new AbortController().signal,
          stdout: { write() { assert.fail("unexpected stdout"); } },
          stderr: { async write(chunk) {
            assert.equal(live, chunk.byteLength);
            assert.ok(live <= 48 * 1024);
            chunks.push(chunk);
          } },
          memoryBudget: { reserve(bytes) {
            assert.equal(live, 0);
            live = bytes;
            let released = false;
            return () => {
              assert.equal(released, false);
              released = true;
              live -= bytes;
            };
          } },
        });
        assert.equal(result.exitCode, 1);
        assert.equal(live, 0);
        assert.equal(Buffer.concat(chunks).toString(),
          `uname: extra operand '${quoted}'\nTry 'uname --help' for more information.\n`);
      });
    }
  }
}
