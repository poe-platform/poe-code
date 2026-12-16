import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandContext } from "safe-bash-contracts";
import { createEnvCommand } from "./index.js";

function context(args: string[], env: Record<string, string> = {}) {
 const values = createCommandArguments(args);
 const output = { stdout: "", stderr: "" };
 const command: CommandContext = {
  command: "env", args: values.args, argumentValues: values, cwd: "/", env,
  fs: createMemoryFuseFileSystem(), stdin: toByteSource(""), signal: new AbortController().signal,
  stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
  stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
 };
 return { command, output };
}

// GNU env.c 9.7: chdir/argv0 use shell quoting, split/arguments use quote().
test("env debug reports argv0 mutation and GNU quotes while preserving child arguments", async () => {
 const parent = { VALUE: "a'b\n", KEEP: "parent" };
 const { command, output } = context(["-v", "-S", '-i -C / -a "new name" ADDED=yes child ${VALUE} ${MISSING} ""'], parent);
 let executions = 0;
 const result = await createEnvCommand({ execute: async child => {
  executions++;
  assert.equal(child.command, "child");
  assert.equal(child.argv0, "new name");
  assert.equal(child.cwd, "/");
  assert.deepEqual(child.args, ["a'b\n", ""]);
  assert.deepEqual({ ...child.env }, { ADDED: "yes" });
  return { exitCode: 7 };
 } }).execute(command);
 assert.equal(result.exitCode, 7);
 assert.equal(executions, 1);
 assert.equal(output.stdout, "");
 assert.equal(output.stderr, [
  "expanding ${VALUE} into 'a\\'b\\n'", "replacing ${MISSING} with null string",
  "split -S:  '-i -C / -a \"new name\" ADDED=yes child ${VALUE} ${MISSING} \"\"'",
  " into:    '-i'", "     &    '-C'", "     &    '/'", "     &    '-a'", "     &    'new name'",
  "     &    'ADDED=yes'", "     &    'child'", "     &    'a\\'b\\n'", "     &    ''",
  "cleaning environ", "setenv:   ADDED=yes", "chdir:    '/'", "argv0:     'new name'",
  "executing: child", "   arg[0]= 'new name'", "   arg[1]= 'a\\'b\\n'", "   arg[2]= ''", "",
 ].join("\n"));
 assert.deepEqual(parent, { VALUE: "a'b\n", KEEP: "parent" });
});

test("env information works after flags and splitting without executing or touching the filesystem", async t => {
 for (const args of [["--help"], ["-v", "--help"], ["-a", "name", "--help"], ["--debug", "--argv0=name", "--help"],
  ["-S", "--help"], ["-S", "-C /missing --help --invalid"], ["-S", "--version"]]) {
  const { command, output } = context(args);
  const lookup = t.mock.method(command.fs, "lookup");
  const execute = t.mock.fn(async () => ({ exitCode: 1 }));
  const result = await createEnvCommand({ execute }).execute(command);
  assert.equal(result.exitCode, 0, JSON.stringify({ args, output }));
  assert.equal(output.stderr, "");
  if (args.at(-1) === "--version") assert.equal(output.stdout, "env (safe-bash virtual implementation)\n");
  else {
   assert.ok(output.stdout.startsWith("Usage: env "));
   assert.ok(output.stdout.includes("-a, --argv0=ARG"));
   assert.ok(output.stdout.includes("-v, --debug"));
  }
  assert.equal(execute.mock.callCount(), 0);
  assert.equal(lookup.mock.callCount(), 0);
 }
});

test("env preserves debug before errors and does not skip invalid split input for later help", async () => {
 for (const [args, expected] of [
  [["-v", "-S", '${VALUE} "unfinished'], "expanding ${VALUE} into 'x'\nenv: no terminating quote in -S string\n"],
  [["-S", "--invalid", "--help"], "env: unrecognized option '--invalid'\n"],
 ] as const) {
  const { command, output } = context([...args], { VALUE: "x" });
  const result = await createEnvCommand().execute(command);
  assert.deepEqual({ ...output, exitCode: result.exitCode }, { stdout: "", stderr: expected, exitCode: 125 });
 }
});

test("env leaves split output quiet before -v and passes child help through", async () => {
 const { command, output } = context(["-S", "-v child --help"]);
 const result = await createEnvCommand({ execute: async child => {
  assert.deepEqual(child.args, ["--help"]);
  return { exitCode: 3 };
 } }).execute(command);
 assert.equal(result.exitCode, 3);
 assert.deepEqual(output, { stdout: "", stderr: "executing: child\n   arg[0]= 'child'\n   arg[1]= '--help'\n" });
});

test("env quotes paths and argv0 separately from literal child arguments", async () => {
 const { command, output } = context(["-v", "-a", "a'b", "child", "line\n\\next"]);
 const result = await createEnvCommand().execute({ ...command, invoke: async (name, args, options) => {
  assert.equal(name, "child");
  assert.equal(options!.argv0, "a'b");
  assert.deepEqual(args, ["line\n\\next"]);
  return { exitCode: 0 };
 } });
 assert.equal(result.exitCode, 0);
 assert.equal(output.stderr, "argv0:     \"a'b\"\nexecuting: child\n   arg[0]= 'a\\'b'\n   arg[1]= 'line\\n\\\\next'\n");
 const missing = context(["-v", "-C", "/a'b", "child"]);
 assert.equal((await createEnvCommand().execute(missing.command)).exitCode, 125);
 assert.ok(missing.output.stderr.startsWith('chdir:    "/a\'b"\n'));
});
