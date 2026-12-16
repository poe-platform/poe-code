import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createMd5sumCommand } from "./index.js";

test("md5sum preserves manifest filename bytes through the published engine", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/raw", new Uint8Array());
  await writeFuseFile(fs, "/caf\u00e9", new Uint8Array());
  await writeFuseFile(fs, "/\ufffd", Uint8Array.of(1));
  // The memory provider requires UTF-8; model an opaque-byte provider lookup.
  const lookup = fs.lookup;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) => lookup(parent,
    name.length === 1 && name[0] === 255 ? Buffer.from("raw") : name, options));
  const longName = "./".repeat(8193) + "raw";
  const manifest = Buffer.from(["\xff", "caf\xc3\xa9", longName].map(name =>
    `d41d8cd98f00b204e9800998ecf8427e  ${name}\n`).join(""), "latin1");
  const stdout: Buffer[] = [];
  let stderr = "";
  const result = await createMd5sumCommand().execute({
    command: "md5sum", args: ["-c", "--strict"], cwd: "/", env: {}, fs, stdin: toByteSource(manifest),
    stdout: { async write(bytes) { stdout.push(Buffer.from(bytes)); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: "" });
  assert.deepEqual(Buffer.concat(stdout), Buffer.from(`\xff: OK\ncaf\xc3\xa9: OK\n${longName}: OK\n`, "latin1"));
});
