import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, shellValueFromBytes, toByteSource } from "safe-bash-contracts";
import { createSeqCommand } from "./index.js";

// Recorded GNU coreutils 9.7/9.10, x86_64 Linux/glibc, LC_ALL=C.
for (const [format, operands, output] of [
  ["%-6.1f", ["0.1", "0.2", "0.9"], "0.1   \n0.3   \n0.5   \n0.7   \n"],
  ["%-06.1f", ["0.1", "0.2", "0.9"], "0.1   \n0.3   \n0.5   \n0.7   \n"],
  ["[%-6.1f]", ["0.1", "0.2", "0.9"], "[0.1   ]\n[0.3   ]\n[0.5   ]\n[0.7   ]\n"],
  ["%-6.1fTAIL", ["0.1", "0.2", "0.9"], "0.1   TAIL\n0.3   TAIL\n0.5   TAIL\n0.7   TAIL\n"],
  ["%-6.1g", ["0.1", "0.2", "0.9"], "0.1   \n0.3   \n0.5   \n0.7   \n"],
  ["%-6.1f", ["0.1", "0.2", "0.7"], "0.1   \n0.3   \n0.5   \n"],
  ["%-6.1f", ["-0.1", "-0.2", "-0.9"], "-0.1  \n-0.3  \n-0.5  \n-0.7  \n"],
  ["%.1f", ["0.1", "0.2", "0.9"], "0.1\n0.3\n0.5\n0.7\n0.9\n"],
  ["%6.1f", ["0.1", "0.2", "0.9"], "   0.1\n   0.3\n   0.5\n   0.7\n   0.9\n"],
  ["%-3.1f", ["0.1", "0.2", "0.9"], "0.1\n0.3\n0.5\n0.7\n0.9\n"],
  ["%-3.1f", ["-0.1", "-0.2", "-0.9"], "-0.1\n-0.3\n-0.5\n-0.7\n-0.9\n"],
  ["%-6.1e", ["0.1", "0.2", "0.9"], "1.0e-01\n3.0e-01\n5.0e-01\n7.0e-01\n9.0e-01\n"],
  ["%-6.1f", ["0", ".25", "1"], "0.0   \n0.2   \n0.5   \n0.8   \n1.0   \n"],
] as const) {
  for (const maxChunkBytes of [16384, 7]) {
    test(`seq endpoint padding, chunk ${maxChunkBytes}: ${format} ${operands.join(" ")}`, async () => {
      const values = createCommandArguments(["-f", format, ...operands]);
      const fs = createMemoryFuseFileSystem();
      const chunks: Buffer[] = [];
      let stderr = "";
      try {
        const result = await createSeqCommand({ limits: { maxChunkBytes } }).execute({
          command: "seq", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
          fs, stdin: toByteSource(""), signal: new AbortController().signal,
          stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        assert.equal(Buffer.concat(chunks).toString(), output);
        assert.ok(chunks.every(chunk => chunk.length <= maxChunkBytes));
      } finally { await fs.destroy(); }
    });
  }
}

test("seq endpoint correction preserves raw affixes and literal trailing spaces", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [format, numbers] of [
      ["%-6.1f", ["0.1   ", "0.3   ", "0.5   ", "0.7   "]],
      ["%+.1f", ["+0.1", "+0.3", "+0.5", "+0.7", "+0.9"]],
      ["% .1f", [" 0.1", " 0.3", " 0.5", " 0.7", " 0.9"]],
    ] as const) {
      const values = createCommandArguments(["-f", shellValueFromBytes(Buffer.concat([
        Buffer.from([0xff]), Buffer.from(`%%[${format}] `), Buffer.from([0xfe, 32]),
      ])), "0.1", "0.2", "0.9"]);
      const chunks: Buffer[] = [];
      let stderr = "";
      const result = await createSeqCommand({ limits: { maxChunkBytes: 7 } }).execute({
        command: "seq", args: values.args, argumentValues: values, cwd: "/", env: { LC_ALL: "C" },
        fs, stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { chunks.push(Buffer.from(bytes)); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.deepEqual(Buffer.concat(chunks), Buffer.concat(numbers.flatMap(number => [
        Buffer.from([0xff]), Buffer.from(`%[${number}] `), Buffer.from([0xfe, 32, 10]),
      ])));
    }
  } finally { await fs.destroy(); }
});
