import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createSedCommand } from "./index.js";

for (const substitute of [false, true]) for (const records of [10, 100, 1000]) {
  test(`sed coalesces buffered ${substitute ? "s///w" : "w"} output for ${records} records`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = Array.from({ length: records }, (_, index) => `line ${String(index).padStart(6, "0")}: alpha beta\n`).join("");
    await writeFuseFile(fs, "/input", Buffer.from(input));
    const write = fs.write!.bind(fs);
    const writes: number[] = [];
    fs.write = async (...args) => { writes.push(args[3].length); return write(...args); };
    try {
      const result = await createSedCommand().execute({
        command: "sed", args: ["-n", substitute ? "s/alpha/omega/w /output" : "w /output", "/input"],
        cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() { assert.fail("unexpected stdout"); } },
        stderr: { async write() { assert.fail("unexpected stderr"); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(Buffer.from(await readFuseFile(fs, "/output")).toString(), substitute ? input.replaceAll("alpha", "omega") : input);
      assert.equal(Buffer.from(await readFuseFile(fs, "/input")).toString(), input);
      assert.equal(writes.length, Math.ceil(input.length / 4096));
    } finally { await fs.destroy(); }
  });
}

for (const [name, input, flags] of [
  ["NUL separators", "alpha\0beta\0last", ["-z"]],
  ["CRLF", "alpha\r\nbeta\r\n", []],
  ["Unicode", "é🌊 alpha\n日本語\n", []],
  ["unterminated final record", "alpha\nbeta", []],
  ["large pattern", `${"a".repeat(8193)}\nlast\n`, []],
  ["unbuffered", "alpha\n".repeat(100), ["-u"]],
] as const) test(`sed buffered output preserves ${name}`, async () => {
  const fs = createMemoryFuseFileSystem();
  const source = Buffer.from(input);
  await writeFuseFile(fs, "/input", source);
  const write = fs.write!.bind(fs);
  let writes = 0;
  fs.write = async (...args) => { writes++; return write(...args); };
  try {
    const result = await createSedCommand().execute({
      command: "sed", args: ["-n", ...flags, "w /output", "/input"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() { assert.fail("unexpected stderr"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/output"), new Uint8Array(source));
    if (name === "unbuffered") assert.equal(writes, 100);
  } finally { await fs.destroy(); }
});
