import assert from "node:assert/strict";
import test from "node:test";
import { BytePath, createMemoryFuseFileSystem, readFuseFile, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createShufCommand } from "../../src/shuf.js";

test("public shuf preserves input, output and entropy pathname bytes", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  const key = (bytes: Uint8Array) => Buffer.from(Buffer.from(bytes).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, bytes, options) => memory.lookup(parent, key(bytes), options),
    create: (parent, bytes, options) => memory.create!(parent, key(bytes), options),
  };
  const input = Buffer.from("/input\xff", "latin1");
  const output = Buffer.from("/output\xfe", "latin1");
  const random = Buffer.from("/random\xfd", "latin1");
  await writeFuseFile(fs, new BytePath(input), Buffer.from("first\nsecond\n"));
  await writeFuseFile(fs, new BytePath(random), Uint8Array.of(0));
  const argumentValues = createCommandArguments([
    shellValueFromBytes(input), "-n1", "-o", shellValueFromBytes(output), "--random-source", shellValueFromBytes(random),
  ]);
  let stdout = "", stderr = "";
  const result = await createShufCommand().execute({
    command: "shuf", args: argumentValues.args, argumentValues, cwd: "/", env: {}, fs,
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, { exitCode: 0, stdout: "", stderr: "" });
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, new BytePath(output))), "first\n");
});
