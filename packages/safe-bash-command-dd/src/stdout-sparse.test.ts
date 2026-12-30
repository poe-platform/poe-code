import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { openCommandFile } from "safe-bash-contracts/filesystem-descriptor";
import { bytes, run } from "./helpers.js";

for (const [input, start, append, expected] of [
  ["XY\0\0", 0, false, "XYcdefgh"],
  ["XY\0", 2, false, "abXYefgh"],
  ["\0".repeat(12), 2, false, "abcdefgh\0\0\0\0\0\0"],
  ["XY\0\0", 0, true, "abcdefghXY\0\0"],
  ["\0\0XY", 0, true, "abcdefghXY"],
  ["\0".repeat(12), 0, true, "abcdefgh\0\0\0\0"],
] as const) test(`sparse borrowed stdout retains size and cursor: ${JSON.stringify({ input, start, append })}`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/output", bytes("abcdefgh"));
  const file = await openCommandFile({ fs, signal: new AbortController().signal, outputBudget: "independent" }, "/output", { access: "write", flag: "r" });
  t.after(async () => { await file.release(); await fs.destroy(); });
  let position = BigInt(start);
  let writes = 0;
  const stdout = { async write(chunk: Uint8Array) {
    writes++;
    if (append) position = (await file.append(chunk)).position!;
    else position += BigInt(await file.write(position, chunk));
  } };
  const result = await run(["bs=2", "conv=sparse,notrunc", "status=none"], bytes(input), {
    fs, stdout,
    stdoutFile: {
      path: "/output", getattr: file.getattr, setattr: file.setattr,
      get position() { return position; },
      async seek(offset) { position = offset; },
    },
  });
  assert.deepEqual(result, { exitCode: 0, stdout: bytes(""), stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes(expected));
  assert.equal(writes, input.includes("XY") ? 1 : 0);
  const cursor = append ? expected.length : start + input.length;
  assert.equal(position, BigInt(cursor));
  await stdout.write(bytes("Z"));
  assert.deepEqual(await readFuseFile(fs, "/output"), bytes(expected.slice(0, cursor) + "Z" + expected.slice(cursor + 1)));
});
