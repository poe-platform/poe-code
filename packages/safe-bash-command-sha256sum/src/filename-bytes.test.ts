import assert from "node:assert/strict";
import { test } from "node:test";
import { BytePath, createMemoryFuseFileSystem, writeFuseFile, type FuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { shellValueFromBytes } from "safe-bash-contracts/value";
import { createSha256sumCommand } from "./index.js";

test("sha256sum round trips byte filenames alongside Unicode and long paths", async t => {
  const memory = createMemoryFuseFileSystem();
  t.after(() => memory.destroy());
  const key = (name: Uint8Array) => Buffer.from(Buffer.from(name).toString("hex"));
  const fs: FuseFileSystem = { ...memory,
    lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    create: (parent, name, options) => memory.create!(parent, key(name), options),
  };
  const rawName = Buffer.from("bad\xff\n", "latin1");
  await writeFuseFile(fs, new BytePath(rawName), new Uint8Array());
  await writeFuseFile(fs, "/café", new Uint8Array());
  await writeFuseFile(fs, "/f", new Uint8Array());
  await writeFuseFile(fs, "/bad\ufffd\n", Buffer.from("wrong file"));
  const longName = "./".repeat(8193) + "f";
  const argumentValues = createCommandArguments([shellValueFromBytes(rawName), "café", longName]);
  const stdout: Buffer[] = [], stderr: Buffer[] = [];
  const context = {
    command: "sha256sum", cwd: "/", env: {}, fs, stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(Buffer.from(bytes)); } },
    signal: new AbortController().signal,
  };
  const command = createSha256sumCommand();
  const generated = await command.execute({ ...context, args: argumentValues.args, argumentValues });
  const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  const manifest = Buffer.concat(stdout);
  assert.equal(generated.exitCode, 0);
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(manifest, Buffer.concat([
    Buffer.from(`\\${hash}  bad\xff\\n\n`, "latin1"), Buffer.from(`${hash}  café\n${hash}  ${longName}\n`),
  ]));
  stdout.length = 0;
  const checked = await command.execute({ ...context, args: ["-c", "--strict"], stdin: toByteSource(manifest) });
  assert.equal(checked.exitCode, 0);
  assert.equal(Buffer.concat(stderr).toString(), "");
  assert.deepEqual(Buffer.concat(stdout), Buffer.concat([
    Buffer.from("\\bad\xff\\n: OK\n", "latin1"), Buffer.from(`café: OK\n${longName}: OK\n`),
  ]));
});
