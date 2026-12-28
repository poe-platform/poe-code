import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createRgCommand } from "./index.js";

// Recorded ripgrep 15.2.0 outputs. Offsets within each line follow
// replacement bytes; each new line retains its original input byte offset.
const cases = [
  ["longer bytes", ["-ob", "-r", "LONG", "a"], "a a\n", "0:LONG\n5:LONG\n"],
  ["longer columns", ["-o", "--column", "-r", "LONG", "a"], "a a\n", "1:1:LONG\n1:6:LONG\n"],
  ["line bases", ["-ob", "--column", "-r", "LONG", "a"], "a a\nz\na a\n", "1:1:0:LONG\n1:6:5:LONG\n3:1:6:LONG\n3:6:11:LONG\n"],
  ["shorter", ["-ob", "--column", "-r", "X", "a+"], "aaa aa a\n", "1:1:0:X\n1:3:2:X\n1:5:4:X\n"],
  ["empty", ["-ob", "--column", "-r", "", "a+"], "aaa aa a\n", "1:1:0:\n1:2:1:\n1:3:2:\n"],
  ["captures", ["-ob", "--column", "-r", "$1$1", "(a+)"], "aa a\n", "1:1:0:aaaa\n1:6:5:aa\n"],
  ["UTF-8", ["-ob", "--column", "-r", "🦊", "é"], "é é\né é", "1:1:0:🦊\n1:6:5:🦊\n2:1:6:🦊\n2:6:11:🦊\n"],
  ["CRLF", ["--crlf", "-ob", "--column", "-r", "LONG", "a"], "a a\r\na a\r\n", "1:1:0:LONG\r\n1:6:5:LONG\r\n2:1:5:LONG\r\n2:6:10:LONG\r\n"],
  ["equal length", ["-ob", "--column", "-r", "X", "a"], "a a\n", "1:1:0:X\n1:3:2:X\n"],
  ["single match", ["-ob", "--column", "-r", "LONG", "a"], "x a\nx a\n", "1:3:2:LONG\n2:3:6:LONG\n"],
  ["no replacement", ["-ob", "--column", "a"], "a a\n", "1:1:0:a\n1:3:2:a\n"],
  ["no prefixes", ["-o", "-r", "LONG", "a"], "a a\n", "LONG\nLONG\n"],
  ["whole line", ["-b", "--column", "-r", "LONG", "a"], "a a\n", "1:1:0:LONG LONG\n"],
] as const;

for (const [name, args, input, expected] of cases) {
  test(`rg replacement positions: ${name}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const size of [1, 7, 64]) {
        const bytes = new TextEncoder().encode(input);
        const stdin = (async function* () {
          const buffer = new Uint8Array(size);
          for (let offset = 0; offset < bytes.length; offset += size) {
            const chunk = bytes.subarray(offset, offset + size);
            buffer.set(chunk);
            yield buffer.subarray(0, chunk.length);
          }
        })();
        const values = createCommandArguments([...args, "-"]);
        let stdout = "", stderr = "";
        const result = await createRgCommand().execute({
          command: "rg", args: values.args, argumentValues: values, cwd: "/", env: {}, fs, stdin,
          stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
          stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
          signal: new AbortController().signal,
        });
        assert.deepEqual({ stdout, stderr, exitCode: result.exitCode },
          { stdout: expected, stderr: "", exitCode: 0 }, `chunk size ${size}`);
      }
    } finally { await fs.destroy(); }
  });
}
