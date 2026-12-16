import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createEnvCommand } from "./index.js";

// GNU coreutils 9.7 env.c checks --chdir before --argv0, before any chdir.
// Keep the package's single-line diagnostic convention for usage errors.
for (const [args, option] of [
 [["-a", "name"], "--argv0 (-a)"],
 [["--argv0=", "ADDED=value"], "--argv0 (-a)"],
 [["-C", "/"], "--chdir (-C)"],
 [["--chdir=/missing", "ADDED=value"], "--chdir (-C)"],
 [["-a", "name", "-C", "/missing"], "--chdir (-C)"],
 [["-S", "-a name ADDED=value"], "--argv0 (-a)"],
 [["--split-string=-C /missing"], "--chdir (-C)"],
] as const) {
 test(`env requires a command: ${JSON.stringify(args)}`, async t => {
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  const getattr = t.mock.method(fs, "getattr");
  const execute = t.mock.fn(async () => ({ exitCode: 0 }));
  const values = createCommandArguments([...args]);
  const env = { KEEP: "parent" };
  let stdout = "", stderr = "";
  const result = await createEnvCommand({ execute }).execute({
   command: "env", args: values.args, argumentValues: values, cwd: "/", env, fs,
   stdin: toByteSource(""), signal: new AbortController().signal,
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
   exitCode: 125, stdout: "", stderr: `env: must specify command with ${option}\n`,
  });
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(getattr.mock.callCount(), 0);
  assert.equal(execute.mock.callCount(), 0);
  assert.deepEqual(env, { KEEP: "parent" });
 });
}

test("env still lists assignments and executes with chdir and argv0", async () => {
 const env = { KEEP: "parent" };
 let stdout = "", stderr = "", executions = 0;
 const command = createEnvCommand({ execute: async context => {
  executions++;
  assert.equal(context.command, "child");
  assert.equal(context.cwd, "/");
  assert.equal(context.argv0, "name");
  assert.deepEqual(context.args, ["argument"]);
  assert.deepEqual({ ...context.env }, { ADDED: "value" });
  return { exitCode: 7 };
 } });
 const context = {
  command: "env", cwd: "/", env, fs: createMemoryFuseFileSystem(),
  stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
 };
 const listing = createCommandArguments(["-i", "ADDED=value"]);
 assert.equal((await command.execute({ ...context, args: listing.args, argumentValues: listing })).exitCode, 0);
 assert.equal(stdout, "ADDED=value\n");
 stdout = "";
 const child = createCommandArguments(["-i", "-C", "/", "-a", "name", "ADDED=value", "child", "argument"]);
 assert.equal((await command.execute({ ...context, args: child.args, argumentValues: child })).exitCode, 7);
 assert.equal(stdout, "");
 assert.equal(stderr, "");
 assert.equal(executions, 1);
 assert.deepEqual(env, { KEEP: "parent" });
});

test("env help works through the standalone portable factory", async () => {
 const values = createCommandArguments(["--help"]);
 let output = "";
 const result = await createEnvCommand().execute({
  command: "env", args: values.args, argumentValues: values, cwd: "/", env: {},
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
  stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  signal: new AbortController().signal,
 });
 assert.equal(result.exitCode, 0, output);
 assert.ok(output.length > 0);
});

test("env long-option prefixes match GNU output without mutating the caller environment", async () => {
 // Recorded GNU env behavior: unique prefixes retain ordinary option semantics.
 for (const [args, expected, status] of [
  [["--ignore-env", "X=1"], "X=1\n", 0],
  [["--un=HOME", "--nu"], "KEEP=yes\0", 0],
  [["--unset", "HOME", "--null"], "KEEP=yes\0", 0],
  [["--un"], "env: option '--un' requires an argument\n", 125],
 ] as const) {
  const values = createCommandArguments(args);
  const env = { HOME: "/home/user", KEEP: "yes" };
  let stdout = "";
  let stderr = "";
  const result = await createEnvCommand().execute({
   command: "env", args: values.args, argumentValues: values, cwd: "/", env,
   fs: createMemoryFuseFileSystem(), stdin: toByteSource(""),
   stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
   stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
   signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, status);
  assert.equal(stdout, status === 0 ? expected : "");
  assert.equal(stderr, status === 0 ? "" : expected);
  assert.deepEqual(env, { HOME: "/home/user", KEEP: "yes" });
 }
});
