import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import { test } from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { createOpCommands, createObjectBackend } from "./index.js";

test("standalone commands acquire template bytes from the supplied VFS", async () => {
  const output: Uint8Array[] = [];
  const errors: Uint8Array[] = [];
  let reads = 0;
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  await writeFuseFile(backing, "/work/template", new TextEncoder().encode("TOKEN={{ op://Team/Login/password }}"));
  const core = backing;
  const context = {
    args: ["inject", "-i", "template"], cwd: "/work", env: {},
    signal: new AbortController().signal,
    stdin: { async *[Symbol.asyncIterator]() { yield new Uint8Array(); } },
    stdout: { async write(bytes: Uint8Array) { output.push(bytes); } },
    stderr: { async write(bytes: Uint8Array) { errors.push(bytes); } },
    fs: { ...core, async read(...args: Parameters<typeof core.read>) { reads++; return core.read(...args); } },
  } as unknown as CommandContext;
  const backend = createObjectBackend({ vaults: [{ id: "team", name: "Team" }],
    items: [{ id: "login", title: "Login", vault: "team", fields: [{ id: "password", value: "synthetic-token" }] }] });
  const result = await createOpCommands({ backend })[0]!.execute(context);
  assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
  assert.ok(reads > 0);
  assert.equal(Buffer.concat(output).toString(), "TOKEN=synthetic-token");
});
