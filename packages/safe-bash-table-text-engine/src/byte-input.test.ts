import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, shellValueFromBytes, toByteSource, type CommandContext } from "safe-bash-contracts";
import { Budget, encode, Inputs, settings } from "./table-text/internal.js";

for (const absolute of [false, true]) {
 test(`table inputs preserve ${absolute ? "absolute" : "relative"} byte filenames and input limits`, async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/raw", encode("raw\n"));
  await writeFuseFile(fs, "/�", encode("other\n"));
  const lookup = fs.lookup;
  t.mock.method(fs, "lookup", (...[parent, name, options]: Parameters<typeof lookup>) =>
   lookup(parent, name.length === 1 && name[0] === 255 ? encode("raw") : name, options));
  const name = shellValueFromBytes(Uint8Array.from(absolute ? [47, 255] : [255]));
  const values = createCommandArguments([name]);
  const context: CommandContext = {
   command: "paste", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
   stdin: toByteSource("stdin\n"), stdout: { async write() {} }, stderr: { async write() {} },
   signal: new AbortController().signal,
  };
  const inputs = new Inputs(context, new Budget(context, settings({})), 10);
  try {
   const reader = await inputs.open(name);
   assert.deepEqual(await reader.next(), encode("raw"));
   assert.equal(await reader.next(), undefined);
   const stdin = await inputs.open(shellValueFromBytes(Uint8Array.of(45)));
   assert.equal(await inputs.open("-"), stdin);
   assert.deepEqual(await stdin.next(), encode("stdin"));
  } finally { await inputs.close(); }
  const limited = new Inputs(context, new Budget(context, settings({ limits: { maxInputBytes: 2 } })), 10);
  try {
   const reader = await limited.open(name);
   await assert.rejects(async () => reader.next(), error => error instanceof FsError && error.code === "EFBIG");
  } finally { await limited.close(); }
  const error = new FsError("EIO");
  t.mock.method(fs, "read", async () => { throw error; });
  const failures: unknown[][] = [];
  const failing = new Inputs(context, new Budget(context, settings({})), 10,
   (...args) => { failures.push(args); });
  try {
   const reader = await failing.open(name);
   assert.equal(await reader.next(), undefined);
   assert.deepEqual(failures, [[error, name]]);
   assert.equal(await reader.next(), undefined);
   assert.equal(failures.length, 1);
  } finally { await failing.close(); }
 });
}
