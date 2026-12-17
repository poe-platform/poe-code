import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem, readFuseFile, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createSha512sumCommand } from "./index.js";

// GNU digest.c treats manifest filenames as bytes; filesystem limits still apply.
test("sha512sum verifies byte filenames alongside Unicode and long paths", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  // Preserve raw byte identity through the UTF-8-only memory provider.
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const rawPath = new BytePath(Buffer.from("/bad\xff\n", "latin1"));
  await writeFuseFile(fs, rawPath, new Uint8Array());
  await writeFuseFile(fs, "/café", new Uint8Array());
  await writeFuseFile(fs, "/f", new Uint8Array());
  const aliasContent = Buffer.from("wrong file");
  await writeFuseFile(fs, "/bad\ufffd\n", aliasContent);
  const longName = "./".repeat(8193) + "f";
  const hash = "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e";
  const manifest = Buffer.concat([
    Buffer.from(`\\${hash}  bad\xff\\n\n`, "latin1"),
    Buffer.from(`${hash}  café\n${hash}  ${longName}\n`),
  ]);
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  const result = await createSha512sumCommand().execute({
    command: "sha512sum", args: ["-c", "--strict"], cwd: "/", env: {}, fs,
    stdin: toByteSource(manifest),
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr.push(Buffer.from(bytes)); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(Buffer.concat(stdout), Buffer.concat([
    Buffer.from("\\bad\xff\\n: OK\n", "latin1"),
    Buffer.from(`café: OK\n${longName}: OK\n`),
  ]));
  for (const path of [rawPath, "/café", "/f"]) assert.deepEqual(await readFuseFile(fs, path), new Uint8Array());
  assert.deepEqual(await readFuseFile(fs, "/bad\ufffd\n"), new Uint8Array(aliasContent));
});
