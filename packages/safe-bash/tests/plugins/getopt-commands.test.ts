import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import * as entry from "../../src/index.js";

test("the default preset and public factories expose enhanced getopt", () => {
  assert.equal(entry.createAgentCommands().filter(command => command.name === "getopt").length, 1);
  for (const name of ["createGetoptCommand", "createGetoptCommands", "getoptCommands"]) {
    assert.ok(name in entry, `Missing public export: ${name}`);
  }
});

test("a saved getopt script round-trips quoted and empty arguments through eval", async () => {
  const fs = entry.createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work");
  const source = "parsed=$(getopt -o a:b:: --long alpha:,beta:: -- \"$@\") || exit \"$?\"\neval \"set -- $parsed\"\nprintf '%s\\n' \"$@\"\n";
  await writeFuseFile(fs, "/work/workflow.sh", new TextEncoder().encode(source));
  const shell = new entry.Shell({ fs: fs, cwd: "/work", env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("sh workflow.sh --alpha \"O'Reilly book\" -b -- tail ''");
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 0, stdout: "--alpha\nO'Reilly book\n-b\n\n--\ntail\n\n", stderr: "",
    });
    assert.deepEqual(await readFuseFile(fs, "/work/workflow.sh"), new TextEncoder().encode(source));
  } finally { await shell.dispose(); }
});

test("getopt retains native partial normalization and target-error status", async () => {
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()), env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("getopt -o a: --long alpha: -- --unknown -a value tail");
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 1, stdout: " -a 'value' -- 'tail'\n", stderr: "getopt: unrecognized option '--unknown'\n",
    });
  } finally { await shell.dispose(); }
});

test("whitespace-separated getopt schemas do not introduce operands through eval", async () => {
  const shell = new entry.Shell({ fs: entry.createMemoryFuseFileSystem() }).use(entry.agentCommands());
  try {
    const result = await shell.exec('parsed=$(getopt -o "" -l "alpha beta" -- --alpha); eval "set -- $parsed"; printf "%s\\n" "$#" "$@"');
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 0, stdout: "2\n--alpha\n--\n", stderr: "",
    });
  } finally { await shell.dispose(); }
});

test("getopt enhanced-mode detection returns native status four", async () => {
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()), env: { LC_ALL: "C" } }).use(entry.agentCommands());
  try {
    const result = await shell.exec("getopt -T");
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, { status: 4, stdout: "", stderr: "" });
  } finally { await shell.dispose(); }
});

test("the aggregate forwards getopt limits without consulting nested replacement", async () => {
  const options = { limits: { maxArguments: 3 } };
  Object.defineProperty(options, "replace", { enumerable: true, get() { throw new Error("Unexpected nested replace"); } });
  const shell = new entry.Shell({ fs: (entry.createMemoryFuseFileSystem()), env: { LC_ALL: "C" } })
    .use(entry.agentCommands({ getopt: options }));
  try {
    const result = await shell.exec("getopt -o a -- -a");
    assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      status: 3, stdout: "", stderr: "getopt: argument count limit exceeded\n",
    });
  } finally { await shell.dispose(); }
});

test("bundled getopt honors POSIX ordering in direct execution and substitution", async () => {
  const shell = new entry.Shell({ fs: entry.createMemoryFuseFileSystem(), env: { POSIXLY_CORRECT: "1" } })
    .use(entry.getoptCommands()).use(entry.printfCommands());
  try {
    for (const script of ["getopt -o -a -- first -a", "parsed=$(getopt -o -a -- first -a); printf '%s\\n' \"$parsed\""]) {
      const result = await shell.exec(script);
      assert.deepEqual({ status: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
        status: 0, stdout: " -- 'first' '-a'\n", stderr: "",
      });
    }
  } finally { await shell.dispose(); }
});
